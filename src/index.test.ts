// What a deploy log shows when the service is started with bad settings: the
// real entry point is run as its own process.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { BACKEND_WITHOUT_ENVIRONMENT, startupProblems } from "./config.js";

const ENTRY_POINT = fileURLToPath(new URL("./index.ts", import.meta.url));
const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const SECRET_KEY = "fsrt_test_abc";
const KEY_NOT_SET =
  "FS_SECRET_KEY is not set. Create a secret key with " +
  "`farthershore backends keys create <business> --for all` and set it on this host " +
  "(it is shown once; " +
  "`farthershore docs read backend/connect` covers replacing a lost one)";
const WRONG_PREFIX = "FS_SECRET_KEY must start with fsrt_live_ or fsrt_test_";

/** Every variable the service reads: none of the caller's reaches it. */
const READ = [
  "FS_SECRET_KEY",
  "FS_BACKEND",
  "FS_ENVIRONMENT",
  "FS_CORE_URL",
  "HOST",
  "PORT",
  "HOSTNAME",
  "LOG_LEVEL",
  "SHUTDOWN_TIMEOUT_SECONDS",
  "DATABASE_URL",
];

/** Runs the entry point with only these settings. */
function start(settings: Record<string, string>): {
  stderr: string;
  stdout: string;
  status: number | null;
} {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !READ.includes(name)),
  );
  const stopped = spawnSync(
    process.execPath,
    ["--import", "tsx", ENTRY_POINT],
    {
      cwd: PACKAGE_ROOT,
      env: { ...inherited, ...settings },
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  return {
    stderr: stopped.stderr,
    stdout: stopped.stdout,
    status: stopped.status,
  };
}

/** What standard error holds when exactly these problems stop the service. */
function linesFor(problems: readonly string[]): string {
  const line = (problem: string): string => `api: ${problem}\n`;
  return problems.map(line).join("");
}

/** What every line starts with: the service's name. */
const PREFIX = linesFor([""]).trimEnd() + " ";

describe("starting with bad settings", () => {
  const cases: [string, Record<string, string>, string[]][] = [
    ["no secret key", {}, [KEY_NOT_SET]],
    ["a blank secret key", { FS_SECRET_KEY: " \t" }, [KEY_NOT_SET]],
    [
      "a secret key with the wrong prefix",
      { FS_SECRET_KEY: "sk_live_wrong" },
      [WRONG_PREFIX],
    ],
    [
      "a port that is not a number",
      { FS_SECRET_KEY: SECRET_KEY, PORT: "eighty" },
      ['PORT "eighty" is not a port number'],
    ],
    [
      "a port that is out of range",
      { FS_SECRET_KEY: SECRET_KEY, PORT: "70000" },
      ['PORT "70000" is not a port number'],
    ],
    [
      "an unknown log level",
      { FS_SECRET_KEY: SECRET_KEY, LOG_LEVEL: "loud" },
      ['LOG_LEVEL "loud" is not one of debug, info, warn, error'],
    ],
    [
      "a shutdown timeout of zero",
      { FS_SECRET_KEY: SECRET_KEY, SHUTDOWN_TIMEOUT_SECONDS: "0" },
      [
        'SHUTDOWN_TIMEOUT_SECONDS "0" is not a whole number of seconds above zero',
      ],
    ],
    [
      "a backend without its environment",
      { FS_SECRET_KEY: SECRET_KEY, FS_BACKEND: "backend" },
      [BACKEND_WITHOUT_ENVIRONMENT],
    ],
    [
      "several problems at once",
      { FS_SECRET_KEY: "sk_live_wrong", PORT: "eighty", FS_BACKEND: "backend" },
      [
        'PORT "eighty" is not a port number',
        WRONG_PREFIX,
        BACKEND_WITHOUT_ENVIRONMENT,
      ],
    ],
  ];

  it.each(cases)(
    "stops on %s with one line for each problem",
    (_name, settings, problems) => {
      const stopped = start(settings);
      // Nothing else: no stack, no error class, no JSON, and never the key.
      expect(stopped.stderr).toBe(linesFor(problems));
      expect(stopped.stdout).toBe("");
      expect(stopped.status).toBe(1);
    },
  );

  it("reports an option only the SDK refuses on one line too", () => {
    const stopped = start({
      FS_SECRET_KEY: SECRET_KEY,
      FS_BACKEND: "backend",
      FS_ENVIRONMENT: "*",
    });
    // The SDK words the problem; it is still one line under the same name.
    const [line, ...rest] = stopped.stderr.split("\n");
    expect(linesFor([line.slice(PREFIX.length)])).toBe(stopped.stderr);
    expect(rest).toEqual([""]);
    expect(line).toContain("environment");
    expect(line).not.toContain("Error");
    expect(stopped.stdout).toBe("");
    expect(stopped.status).toBe(1);
  });

  it("never writes the secret key", () => {
    const stopped = start({ FS_SECRET_KEY: "sk_live_very_secret", PORT: "x" });
    expect(stopped.stderr + stopped.stdout).not.toContain("very_secret");
    expect(stopped.status).toBe(1);
  });

  it("says the same sentence as the other templates for a backend alone", () => {
    expect(BACKEND_WITHOUT_ENVIRONMENT).toBe(
      "FS_BACKEND is set but FS_ENVIRONMENT is not. Set FS_ENVIRONMENT to production " +
        "or to the name of a preview environment, or unset FS_BACKEND",
    );
  });
});

describe("startupProblems", () => {
  it("is the message of an error, without its class or stack", () => {
    expect(startupProblems(new TypeError("bad option"))).toEqual([
      "bad option",
    ]);
    expect(startupProblems("bad option")).toEqual(["bad option"]);
  });
});
