// ---------------------------------------------------------------------------
// config.ts — every setting this service reads from its environment, in one
// place. The rest of the code takes these values as arguments, and the SDK
// gets every option in code from here: it reads no variable itself.
// ---------------------------------------------------------------------------

import {
  BACKEND_ENV,
  ENVIRONMENT_ENV,
  SECRET_KEY_ENV,
  SECRET_KEY_PREFIXES,
  secretKeyKind,
} from "@farthershore/backend";

/** Default listen port. 3000 is the documented FartherShore scaffold port. */
export const DEFAULT_PORT = 3000;

/** Default time, in seconds, between a stop signal and the process exiting. */
export const DEFAULT_SHUTDOWN_TIMEOUT_SECONDS = 20;

/** The log levels `LOG_LEVEL` accepts, quietest last. */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;

/** One of {@link LOG_LEVELS}. */
export type LogLevel = (typeof LOG_LEVELS)[number];

/** The level used when `LOG_LEVEL` is not set. */
export const DEFAULT_LOG_LEVEL: LogLevel = "info";

/** The service's settings. */
export type Config = {
  /**
   * The one interface to listen on (`HOST`), such as `127.0.0.1` behind a
   * private tunnel. `undefined` listens on every interface.
   */
  host: string | undefined;
  /** The port to listen on. 0 asks for any free port. */
  port: number;
  /** The business's secret key (`FS_SECRET_KEY`). */
  secretKey: string;
  /** Exact backend slug this deployment serves (`FS_BACKEND`). */
  backend: string | undefined;
  /** Exact environment this deployment serves (`FS_ENVIRONMENT`). */
  environment: string | undefined;
  /**
   * The platform API URL, for a deployment that targets a non-production
   * FartherShore environment. `undefined` uses the SDK's default.
   */
  apiUrl: string | undefined;
  /** Names this replica in the health it reports (`HOSTNAME`). */
  instanceId: string | undefined;
  /** The quietest level that is logged (`LOG_LEVEL`). */
  logLevel: LogLevel;
  /**
   * How long the whole shutdown may take, from the stop signal to the process
   * exiting, in milliseconds (`SHUTDOWN_TIMEOUT_SECONDS`).
   */
  shutdownTimeoutMs: number;
  /** Isolated database URL for this deployment (`DATABASE_URL`). */
  databaseUrl: string | undefined;
};

/**
 * What a backend named without its environment is answered with. The other
 * templates say the same.
 */
export const BACKEND_WITHOUT_ENVIRONMENT =
  `${BACKEND_ENV} is set but ${ENVIRONMENT_ENV} is not. ` +
  `Set ${ENVIRONMENT_ENV} to production or to the name of a preview environment, ` +
  `or unset ${BACKEND_ENV}`;

/** Every problem found in the environment, reported together. */
export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`invalid configuration: ${problems.join("; ")}`);
    this.name = "ConfigError";
    this.problems = problems;
  }
}

/**
 * Reads the service's settings from the environment.
 *
 * @throws {ConfigError} Naming every problem at once, so a deploy does not
 *   fail on them one at a time.
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): Config {
  const problems: string[] = [];
  const config: Config = {
    host: nonEmpty(env.HOST),
    port: readPort(env, problems),
    secretKey: readSecretKey(env, problems),
    backend: nonEmpty(env[BACKEND_ENV]),
    environment: nonEmpty(env[ENVIRONMENT_ENV]),
    apiUrl: nonEmpty(env.FS_CORE_URL),
    instanceId: nonEmpty(env.HOSTNAME),
    logLevel: readLogLevel(env, problems),
    shutdownTimeoutMs: readShutdownTimeoutMs(env, problems),
    databaseUrl: nonEmpty(env.DATABASE_URL),
  };
  if (config.backend !== undefined && config.environment === undefined) {
    problems.push(BACKEND_WITHOUT_ENVIRONMENT);
  }
  if (problems.length > 0) throw new ConfigError(problems);
  return config;
}

/**
 * What stopped the service from starting, one entry for each problem: every
 * problem of a {@link ConfigError}, or the message of any other error, such
 * as an option the SDK refuses. Never a stack or an error's class name.
 */
export function startupProblems(error: unknown): readonly string[] {
  if (error instanceof ConfigError) return error.problems;
  if (error instanceof Error) return [error.message];
  return [String(error)];
}

/**
 * Resolve the listen port from the environment: `PORT`, or the default when
 * it is unset. A malformed or out-of-range `PORT` is a configuration problem,
 * never a silent fallback: a service on a port nobody asked for passes its
 * own checks while the host's probe hits nothing.
 *
 * @throws {ConfigError} When `PORT` is not a whole number from 0 to 65535.
 */
export function resolvePort(
  env: Record<string, string | undefined> = process.env,
): number {
  const problems: string[] = [];
  const port = readPort(env, problems);
  if (problems.length > 0) throw new ConfigError(problems);
  return port;
}

const WHOLE_NUMBER = /^\d+$/;
const HIGHEST_PORT = 65535;

function readPort(
  env: Record<string, string | undefined>,
  problems: string[],
): number {
  const raw = nonEmpty(env.PORT);
  if (raw === undefined) return DEFAULT_PORT;
  const port = Number(raw);
  if (!WHOLE_NUMBER.test(raw) || port > HIGHEST_PORT) {
    problems.push(`PORT "${raw}" is not a port number`);
    return DEFAULT_PORT;
  }
  return port;
}

function readSecretKey(
  env: Record<string, string | undefined>,
  problems: string[],
): string {
  const secretKey = nonEmpty(env[SECRET_KEY_ENV]);
  if (secretKey === undefined) {
    problems.push(
      `${SECRET_KEY_ENV} is not set. Create a secret key with ` +
        "`farthershore backends keys create <business> --for all` and set it on this host " +
        "(it is shown once; " +
        "`farthershore docs read backend/connect` covers replacing a lost one)",
    );
    return "";
  }
  if (secretKeyKind(secretKey) === null) {
    // The key itself is never part of the message.
    problems.push(
      `${SECRET_KEY_ENV} must start with ${SECRET_KEY_PREFIXES.live} or ${SECRET_KEY_PREFIXES.test}`,
    );
    return "";
  }
  return secretKey;
}

function readLogLevel(
  env: Record<string, string | undefined>,
  problems: string[],
): LogLevel {
  const raw = nonEmpty(env.LOG_LEVEL);
  if (raw === undefined) return DEFAULT_LOG_LEVEL;
  const level = raw.toLowerCase();
  if (!isLogLevel(level)) {
    problems.push(`LOG_LEVEL "${raw}" is not one of ${LOG_LEVELS.join(", ")}`);
    return DEFAULT_LOG_LEVEL;
  }
  return level;
}

function isLogLevel(value: string): value is LogLevel {
  return (LOG_LEVELS as readonly string[]).includes(value);
}

function readShutdownTimeoutMs(
  env: Record<string, string | undefined>,
  problems: string[],
): number {
  const raw = nonEmpty(env.SHUTDOWN_TIMEOUT_SECONDS);
  if (raw === undefined) return DEFAULT_SHUTDOWN_TIMEOUT_SECONDS * 1000;
  const seconds = Number(raw);
  if (!WHOLE_NUMBER.test(raw) || seconds === 0) {
    problems.push(
      `SHUTDOWN_TIMEOUT_SECONDS "${raw}" is not a whole number of seconds above zero`,
    );
    return DEFAULT_SHUTDOWN_TIMEOUT_SECONDS * 1000;
  }
  return seconds * 1000;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed;
}
