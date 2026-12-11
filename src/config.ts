// ---------------------------------------------------------------------------
// config.ts — every setting this service reads from its environment, in one
// place. The rest of the code takes these values as arguments, and the SDK
// gets its options in code from here.
// ---------------------------------------------------------------------------

import {
  BACKEND_ENV,
  ENVIRONMENT_ENV,
  SECRET_KEY_ENV,
} from "@farthershore/backend";

/** Default listen host (loopback-only for private tunnel deployments). */
export const DEFAULT_HOST = "127.0.0.1";

/** Default listen port. 3000 is the documented FartherShore scaffold port. */
export const DEFAULT_PORT = 3000;

/** The service's settings. */
export type Config = {
  /** The host interface to bind (defaults to 127.0.0.1 for private tunnels). */
  host: string;
  /** The port to listen on. */
  port: number;
  /** The business's reusable secret key, or `undefined` when unset. */
  secretKey: string | undefined;
  /** Exact backend slug this deployment serves (`FS_BACKEND`). */
  backend: string | undefined;
  /** Exact environment this deployment serves (`FS_ENVIRONMENT`). */
  environment: string | undefined;
  /** Isolated database URL for this deployment (`DATABASE_URL`). */
  databaseUrl: string | undefined;
  /**
   * The platform API URL, for a deployment that targets a non-production
   * FartherShore environment. `undefined` uses the SDK's default.
   */
  apiUrl: string | undefined;
  /** Whether this process runs in production (`NODE_ENV=production`). */
  production: boolean;
};

/** Reads the service's settings from the environment. */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): Config {
  return {
    host: nonEmpty(env.HOST) ?? DEFAULT_HOST,
    port: resolvePort(env),
    secretKey: nonEmpty(env[SECRET_KEY_ENV]),
    backend: nonEmpty(env[BACKEND_ENV]),
    environment: nonEmpty(env[ENVIRONMENT_ENV]),
    databaseUrl: nonEmpty(env.DATABASE_URL),
    apiUrl: nonEmpty(env.FS_CORE_URL),
    production: env.NODE_ENV === "production",
  };
}

/**
 * Resolve the listen port from the environment. A malformed or out-of-range
 * `PORT` falls back to the default rather than handing `app.listen` a `NaN`
 * (which silently binds a random ephemeral port — the container then passes
 * its own health check while the platform's probe hits nothing).
 */
export function resolvePort(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    return DEFAULT_PORT;
  }
  return parsed;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed;
}
