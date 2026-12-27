import type { Server } from "node:http";

import { initFromEnv, type FartherShoreInstance } from "@farthershore/backend";
import { buildApp } from "./app.js";
import { type Config, loadConfig, startupProblems } from "./config.js";
import { createLog, type Log, type LogFields } from "./logs.js";
import { Readiness } from "./readiness.js";
import {
  loadAndCompareRoutes,
  loadUntilReady,
  sdkOptions,
  stopGracefully,
} from "./startup.js";

// A configuration problem stops the process here, before it listens, with
// every problem named. Nothing is guessed and nothing falls back silently.
function configOrExit(): Config {
  try {
    return loadConfig();
  } catch (error) {
    exitWith(error);
  }
}

// Every SDK option is set in code, from the one config module. Creating the
// SDK makes no network call; it refuses a secret key of the wrong form.
function sdkOrExit(config: Config, log: Log): FartherShoreInstance {
  try {
    return initFromEnv(sdkOptions(config, log));
  } catch (error) {
    exitWith(error);
  }
}

// One plain line for each problem on standard error, then a non-zero exit: a
// deploy log shows only what to fix, with no stack and no error class.
function exitWith(error: unknown): never {
  for (const problem of startupProblems(error)) {
    process.stderr.write(`api: ${problem}\n`);
  }
  process.exit(1);
}

const config = configOrExit();
const log = createLog(config.logLevel);
const fs = sdkOrExit(config, log);
// Why `GET /readyz` is not ready: startup and shutdown below tell it.
const readiness = new Readiness();
const app = buildApp(fs, log, readiness);

// Listen FIRST. Loading the SDK's configuration talks to
// the platform, which can legitimately refuse (409 `no_backend` before the
// business has a backend row, for instance) or be unreachable. A process that
// dies on that looks to the host like a crash-looping image; one that stays up
// serves `GET /healthz`, answers `GET /readyz` with 503 and a one-word cause,
// logs the actual code and message, and keeps every verified route fail-closed through the SDK
// middleware — which is the diagnosable failure, not the silent one.
const server = listen();

/** Every interface, unless `HOST` names the one to listen on. */
function listen(): Server {
  if (config.host === undefined) return app.listen(config.port, onListening);
  return app.listen(config.port, config.host, onListening);
}

function onListening(error?: Error): void {
  if (error) {
    log.error("listen failed", { error: error.message });
    process.exit(1);
  }
  log.info("api-template-node listening", boundAddress());
}

/** What was actually bound: the port differs from `PORT` when that is 0. */
function boundAddress(): LogFields {
  const address = server.address();
  if (address !== null && typeof address === "object") {
    return { host: address.address, port: address.port };
  }
  return { port: config.port };
}

// In the background: load the SDK's configuration, compare the routes this
// app implements with the ones the business declares, and report this replica
// ready. It keeps trying until it succeeds or the process is stopping.
const loading = new AbortController();
void loadUntilReady({
  load: () => loadAndCompareRoutes(fs, app, log),
  log,
  signal: loading.signal,
  readiness,
});

let stopping = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) return;
  stopping = true;
  // A probe on a connection that is still open says why it is turned away.
  readiness.stop();
  log.info("shutting down", { signal });
  loading.abort();
  let clean = false;
  try {
    clean = await stopGracefully({
      server,
      flush: () => fs.shutdown(),
      timeoutMs: config.shutdownTimeoutMs,
      log,
    });
  } catch (error) {
    log.error("shutdown failed", { error: String(error) });
  }
  let exitCode = 1;
  if (clean) exitCode = 0;
  process.exit(exitCode);
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
