import {
  initFromEnv,
  type FartherShoreInitOptions,
} from "@farthershore/backend";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { bootstrapFailureMessage, missingSecretKeyMessage } from "./startup.js";

const config = loadConfig();

// Fail fast in production the way the platform's own services do; warn in
// development so `npm run dev` and the tests still work unconfigured. The key
// is host configuration, so it is easy to ship the image before setting it.
const missingKey = missingSecretKeyMessage(config);
if (missingKey !== null) {
  if (config.production) {
    console.error(`FATAL: ${missingKey}`);
    process.exit(1);
  }
  console.warn(`WARNING: ${missingKey}`);
}

// Every SDK option is set here, in code, from the one config module.
const options: FartherShoreInitOptions = {};
if (config.secretKey !== undefined) options.secretKey = config.secretKey;
if (config.apiUrl !== undefined) options.coreUrl = config.apiUrl;
const fs = initFromEnv(options);
const app = buildApp(fs);
const port = config.port;

// Listen FIRST. `fs.ready()` talks to core, and core can legitimately refuse
// (409 `no_backend` before the business has a backend row, for instance). A
// process that dies on that unhandled rejection looks to the host like a
// crash-looping image; one that stays up serves `GET /healthz`, logs the
// actual code and message, and keeps every verified route fail-closed through
// the SDK middleware — which is the diagnosable failure, not the silent one.
const server = app.listen(port, () => {
  console.log(`api-template-node listening on port ${port}`);
});

// Bootstrap, reconcile the implemented route surface, and report this replica
// ready. The SDK keeps this best-effort; the catch covers the remaining case
// where bootstrap itself throws.
try {
  await fs.ready(app);
} catch (error) {
  console.error(bootstrapFailureMessage(error));
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  try {
    await fs.shutdown();
  } finally {
    server.close((error) => {
      if (error) {
        console.error(`${signal} shutdown failed`, error);
        process.exitCode = 1;
      }
    });
  }
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
