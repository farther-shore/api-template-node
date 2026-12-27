// ---------------------------------------------------------------------------
// logs.ts — the service's log: one JSON object per line on stderr, so a log
// collector can index it. Never log a secret key or a request body.
// ---------------------------------------------------------------------------

import type { LogLevel } from "./config.js";

/** Extra facts on a log line. */
export type LogFields = Readonly<Record<string, unknown>>;

/**
 * The service's log. It is also what the SDK writes its warnings to: pass it
 * as the SDK's `logger` option.
 */
export type Log = {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
};

const RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/**
 * Creates a log that writes lines at `level` and above.
 *
 * @param level The quietest level to write.
 * @param write Where a finished line goes. Standard error by default.
 */
export function createLog(
  level: LogLevel,
  write: (line: string) => void = writeStderr,
): Log {
  const emit = (at: LogLevel, message: string, fields: LogFields = {}) => {
    if (RANK[at] < RANK[level]) return;
    write(
      JSON.stringify({
        ...fields,
        time: new Date().toISOString(),
        level: at,
        msg: message,
      }),
    );
  };
  return {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
  };
}

function writeStderr(line: string): void {
  process.stderr.write(`${line}\n`);
}
