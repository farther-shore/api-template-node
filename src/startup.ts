// ---------------------------------------------------------------------------
// startup.ts — what `index.ts` logs before and during startup, factored out
// so it is testable. `index.ts` itself is a module with
// top-level `await` that binds a port, so it cannot be imported by a test.
// ---------------------------------------------------------------------------

import { SECRET_KEY_ENV } from "@farthershore/backend";

import type { Config } from "./config.js";

/**
 * Describe a startup bootstrap failure for the log.
 *
 * Startup bootstrap talks to core, and core answers with a typed
 * `FartherShoreError` (`code` + `message`) — for example 409 `no_backend` when
 * the business has no backend row yet. Surfacing both is the whole point: an
 * unhandled rejection here used to kill the process with a stack trace and no
 * cause, and the platform then reported a crash-looping container rather than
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

/**
 * The line logged when the secret key is not set, or `null` when it is.
 * Without the key `ctx.report()` has nothing to sign with, and an unmetered
 * request is unbilled revenue.
 */
export function missingSecretKeyMessage(config: Config): string | null {
  if (config.secretKey !== undefined) return null;
  return (
    `${SECRET_KEY_ENV} is not set. Metered routes cannot sign usage reports ` +
    "and will fail. Set the business's default secret key on this host (it " +
    "was shown once when the business was created; `farthershore docs read " +
    "backend/connect` covers replacing a lost one)."
  );
}

/** The single line logged when startup bootstrap fails. */
export function bootstrapFailureMessage(error: unknown): string {
  const { code, message } = describeBootstrapFailure(error);
  return (
    `FartherShore startup bootstrap failed (${code}): ${message}. ` +
    "The process keeps serving GET /healthz; verified routes stay fail-closed " +
    "until bootstrap succeeds."
  );
}
