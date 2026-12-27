// ---------------------------------------------------------------------------
// startup.ts — how the process starts and stops, factored out of `index.ts`
// so it is testable: `index.ts` reads the environment, binds a port and
// installs signal handlers the moment it is imported, so no test can load it.
// ---------------------------------------------------------------------------

import { setTimeout as delay } from "node:timers/promises";

import type {
  FartherShoreInitOptions,
  FartherShoreInstance,
} from "@farthershore/backend";

import type { Config } from "./config.js";
import type { Log } from "./logs.js";
import type { Readiness } from "./readiness.js";

/**
 * The SDK's options, every one set in code from the service's own settings.
 * The empty `env` means the SDK reads nothing from the process environment
 * itself: `src/config.ts` is the only reader.
 */
export function sdkOptions(config: Config, log: Log): FartherShoreInitOptions {
  const options: FartherShoreInitOptions = {
    secretKey: config.secretKey,
    logger: log,
    env: {},
  };
  if (config.apiUrl !== undefined) options.coreUrl = config.apiUrl;
  if (config.backend !== undefined) options.backend = config.backend;
  if (config.environment !== undefined) {
    options.environment = config.environment;
  }
  if (config.instanceId !== undefined) options.instanceId = config.instanceId;
  return options;
}

/**
 * Describe a startup bootstrap failure for the log.
 *
 * Startup bootstrap talks to the platform, which answers with a typed
 * `FartherShoreError` (`code` + `message`) — for example 409 `no_backend` when
 * the business has no backend row yet. Surfacing both is the whole point: an
 * unhandled rejection here used to kill the process with a stack trace and no
 * cause, and the host then reported a crash-looping container rather than
 * "you have not created a backend".
 */
export function describeBootstrapFailure(error: unknown): {
  code: string;
  message: string;
} {
  let code = "bootstrap_failed";
  const typed = (error as { code?: unknown } | null | undefined)?.code;
  if (typeof typed === "string") code = typed;
  let message = String(error ?? "unknown error");
  if (error instanceof Error) message = error.message;
  return { code, message };
}

/** The single line logged when startup bootstrap fails. */
export function bootstrapFailureMessage(error: unknown): string {
  const { code, message } = describeBootstrapFailure(error);
  return (
    `FartherShore startup bootstrap failed (${code}): ${message}. ` +
    "The process keeps serving GET /healthz; GET /readyz answers 503 and " +
    "verified routes stay fail-closed until bootstrap succeeds."
  );
}

/**
 * Loads the SDK's configuration, then compares the routes the app serves with
 * the ones the business declares and logs what it found. A difference is
 * reported to the platform by the SDK; it never stops the service.
 *
 * @throws When the configuration cannot be loaded, so the caller tries again.
 */
export async function loadAndCompareRoutes(
  fs: Pick<FartherShoreInstance, "ensureBootstrapped" | "ready">,
  app: unknown,
  log: Log,
): Promise<void> {
  await fs.ensureBootstrapped();
  const report = await fs.ready(app);
  // null: the comparison could not complete, which the SDK has logged.
  log.info("routes compared", { routes_in_sync: report?.inSync ?? null });
}

/** How long to wait before each new attempt; the last one repeats. */
export const RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000];

/** What {@link loadUntilReady} needs. */
export type LoadOptions = {
  /** Loads the SDK's configuration. Throws when it cannot. */
  load: () => Promise<unknown>;
  log: Log;
  /** Aborted when the process is stopping: no further attempt is made. */
  signal: AbortSignal;
  /** Told how each attempt ended, so `GET /readyz` can name the cause. */
  readiness?: Readiness;
  /** Overrides {@link RETRY_DELAYS_MS}. */
  delaysMs?: readonly number[];
  /** Waits between attempts. Returns early when `signal` aborts. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
};

/**
 * Loads the SDK's configuration, trying again until it succeeds or the
 * process is stopping. The service is already listening while this runs: a
 * platform that cannot be reached, or a backend that is not declared yet,
 * keeps `GET /readyz` at 503 and is logged with its code — it does not stop
 * the process, and it heals on its own once the cause is fixed. The probe's
 * answer names the cause with one word; the log has the rest.
 *
 * @returns Whether the configuration was loaded.
 */
export async function loadUntilReady(options: LoadOptions): Promise<boolean> {
  const delays = options.delaysMs ?? RETRY_DELAYS_MS;
  const sleep = options.sleep ?? sleepFor;
  let attempt = 0;
  while (!options.signal.aborted) {
    try {
      await options.load();
      options.readiness?.loaded();
      options.log.info("ready");
      return true;
    } catch (error) {
      options.readiness?.loadFailed(error);
      const retryInMs = delays[Math.min(attempt, delays.length - 1)] ?? 0;
      attempt += 1;
      options.log.warn(bootstrapFailureMessage(error), {
        code: describeBootstrapFailure(error).code,
        attempt,
        retry_in_ms: retryInMs,
      });
      await sleep(retryInMs, options.signal);
    }
  }
  return false;
}

async function sleepFor(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch {
    // Aborted: the process is stopping, and the caller's loop sees the signal.
  }
}

/**
 * The longest part of the shutdown budget kept back for usage that is still
 * being delivered once requests have finished.
 */
export const USAGE_RESERVE_MS = 2_000;

/** What {@link stopGracefully} needs. */
export type StopOptions = {
  /** The listening HTTP server. */
  server: {
    close(callback: (error?: Error) => void): unknown;
    closeAllConnections(): void;
  };
  /** Waits for usage still being delivered: `fs.shutdown()`. */
  flush: () => Promise<unknown>;
  /** The whole budget, from the stop signal to the process exiting. */
  timeoutMs: number;
  log: Log;
};

/**
 * Stops in order, inside one budget: stop accepting connections and let
 * requests in flight finish, then wait for the usage they reported to be
 * delivered. The order matters: a request that is still running can still
 * report usage, so the SDK is shut down only after the server has stopped.
 *
 * @returns Whether everything finished inside the budget.
 */
export async function stopGracefully(options: StopOptions): Promise<boolean> {
  const { server, flush, timeoutMs, log } = options;
  const deadline = Date.now() + timeoutMs;
  const reserveMs = Math.min(USAGE_RESERVE_MS, Math.floor(timeoutMs / 2));

  const requestsFinished = await within(
    closeServer(server),
    timeoutMs - reserveMs,
  );
  if (!requestsFinished) {
    log.warn("requests still running at the shutdown timeout; closing them");
    server.closeAllConnections();
  }

  const usageDelivered = await within(
    flush(),
    Math.max(0, deadline - Date.now()),
  );
  if (!usageDelivered) {
    log.warn("usage still being delivered at the shutdown timeout");
  }
  return requestsFinished && usageDelivered;
}

function closeServer(server: StopOptions["server"]): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

/** Whether `work` finished within `ms`. A failure of `work` is thrown. */
async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
