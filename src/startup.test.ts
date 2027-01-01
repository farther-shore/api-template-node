import { ErrorCode } from "@farthershore/backend";
import { describe, expect, it } from "vitest";

import {
  ConfigError,
  DEFAULT_PORT,
  loadConfig,
  resolvePort,
} from "./config.js";
import { createLog, type Log } from "./logs.js";
import { NotReadyCode, Readiness } from "./readiness.js";
import {
  bootstrapFailureMessage,
  describeBootstrapFailure,
  loadAndCompareRoutes,
  loadUntilReady,
  sdkOptions,
  stopGracefully,
  USAGE_RESERVE_MS,
} from "./startup.js";

const SECRET_KEY = "fsrt_test_abc";

/** The problems `loadConfig` reports for an environment. */
function problemsOf(env: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return [...error.problems];
    throw error;
  }
  return [];
}

/** A log that keeps its lines, parsed, for assertions. */
function recordingLog(): { log: Log; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const log = createLog("debug", (line) => {
    lines.push(JSON.parse(line) as Record<string, unknown>);
  });
  return { log, lines };
}

describe("resolvePort", () => {
  it("defaults to the documented scaffold port", () => {
    expect(DEFAULT_PORT).toBe(3000);
    expect(resolvePort({})).toBe(3000);
    expect(resolvePort({ PORT: "" })).toBe(3000);
  });

  it("honours an explicit PORT", () => {
    expect(resolvePort({ PORT: "8080" })).toBe(8080);
    expect(resolvePort({ PORT: " 4000 " })).toBe(4000);
  });

  it("accepts 0, which asks for any free port", () => {
    expect(resolvePort({ PORT: "0" })).toBe(0);
    expect(resolvePort({ PORT: "65535" })).toBe(65535);
  });

  it("never yields NaN or an out-of-range port", () => {
    // A malformed PORT is a configuration problem, never a silent fallback
    // to a port nobody asked for.
    for (const raw of ["not-a-port", "70000", "65536", "-1", "3000.5"]) {
      expect(() => resolvePort({ PORT: raw })).toThrow(ConfigError);
      expect(problemsOf({ FS_SECRET_KEY: SECRET_KEY, PORT: raw })).toEqual([
        `PORT "${raw}" is not a port number`,
      ]);
    }
  });
});

describe("describeBootstrapFailure", () => {
  it("surfaces a typed SDK error's code and message", () => {
    const error = Object.assign(new Error("bootstrap returned HTTP 409"), {
      code: "no_backend",
    });
    expect(describeBootstrapFailure(error)).toEqual({
      code: "no_backend",
      message: "bootstrap returned HTTP 409",
    });
  });

  it("falls back for an untyped throw", () => {
    expect(describeBootstrapFailure(new Error("boom"))).toEqual({
      code: "bootstrap_failed",
      message: "boom",
    });
    expect(describeBootstrapFailure("boom").code).toBe("bootstrap_failed");
  });

  it("logs the code, the message, and that /healthz survives", () => {
    const line = bootstrapFailureMessage(
      Object.assign(new Error("no backend configured"), {
        code: "no_backend",
      }),
    );
    expect(line).toContain("no_backend");
    expect(line).toContain("no backend configured");
    expect(line).toContain("/healthz");
    expect(line).toContain("/readyz");
  });
});

describe("loadConfig", () => {
  it("reads every setting from the environment in one place", () => {
    expect(
      loadConfig({
        HOST: "127.0.0.1",
        PORT: "8080",
        FS_SECRET_KEY: " fsrt_test_abc ",
        FS_BACKEND: "backend",
        FS_ENVIRONMENT: "pr-42",
        DATABASE_URL: "postgres://local/pr42",
        FS_CORE_URL: "https://api.example.test",
        HOSTNAME: "replica-1",
        LOG_LEVEL: "WARN",
        SHUTDOWN_TIMEOUT_SECONDS: "45",
      }),
    ).toEqual({
      host: "127.0.0.1",
      port: 8080,
      secretKey: "fsrt_test_abc",
      backend: "backend",
      environment: "pr-42",
      apiUrl: "https://api.example.test",
      instanceId: "replica-1",
      logLevel: "warn",
      shutdownTimeoutMs: 45_000,
      databaseUrl: "postgres://local/pr42",
    });
    expect(loadConfig({ FS_SECRET_KEY: SECRET_KEY })).toEqual({
      host: undefined,
      port: 3000,
      secretKey: SECRET_KEY,
      backend: undefined,
      environment: undefined,
      apiUrl: undefined,
      instanceId: undefined,
      logLevel: "info",
      shutdownTimeoutMs: 20_000,
      databaseUrl: undefined,
    });
  });

  it("listens on every interface unless HOST names one", () => {
    expect(loadConfig({ FS_SECRET_KEY: SECRET_KEY }).host).toBeUndefined();
    expect(loadConfig({ FS_SECRET_KEY: SECRET_KEY, HOST: "  " }).host).toBe(
      undefined,
    );
    expect(
      loadConfig({ FS_SECRET_KEY: SECRET_KEY, HOST: "127.0.0.1" }).host,
    ).toBe("127.0.0.1");
  });

  it("refuses to start without a secret key", () => {
    expect(problemsOf({})).toEqual([expect.stringContaining("FS_SECRET_KEY")]);
    expect(problemsOf({ FS_SECRET_KEY: "  " })).toEqual([
      expect.stringContaining("FS_SECRET_KEY"),
    ]);
    expect(problemsOf({ FS_SECRET_KEY: SECRET_KEY })).toEqual([]);
  });

  it("says a missing, empty or blank secret key is not set, and what to do", () => {
    // The same sentence in every template.
    const problem =
      "FS_SECRET_KEY is not set. Create a secret key with " +
      "`farthershore backends keys create <business> --for all` and set it on this host " +
      "(it is shown once; " +
      "`farthershore docs read backend/connect` covers replacing a lost one)";
    for (const env of [{}, { FS_SECRET_KEY: "" }, { FS_SECRET_KEY: " \t\n" }]) {
      expect(problemsOf(env)).toEqual([problem]);
    }
  });

  it("refuses a secret key with the wrong prefix, beside every other problem", () => {
    const problem = "FS_SECRET_KEY must start with fsrt_live_ or fsrt_test_";
    for (const key of ["sk_live_wrong", "fsrt_wrong", "fsrt_live-x"]) {
      const problems = problemsOf({ FS_SECRET_KEY: key, PORT: "http" });
      expect(problems).toEqual([expect.stringContaining("PORT"), problem]);
      // The message never repeats the key.
      expect(problems.join(" ")).not.toContain(key);
    }
    expect(problemsOf({ FS_SECRET_KEY: "fsrt_live_abc" })).toEqual([]);
    expect(problemsOf({ FS_SECRET_KEY: "fsrt_test_abc" })).toEqual([]);
  });

  it("needs FS_ENVIRONMENT whenever FS_BACKEND is set", () => {
    expect(
      problemsOf({ FS_SECRET_KEY: SECRET_KEY, FS_BACKEND: "backend" }),
    ).toEqual([expect.stringContaining("FS_ENVIRONMENT")]);
    // An environment alone is fine: the secret key selects the backend.
    expect(
      problemsOf({ FS_SECRET_KEY: SECRET_KEY, FS_ENVIRONMENT: "production" }),
    ).toEqual([]);
  });

  it("refuses a log level or a shutdown timeout it does not know", () => {
    expect(
      problemsOf({ FS_SECRET_KEY: SECRET_KEY, LOG_LEVEL: "loud" }),
    ).toEqual([expect.stringContaining("LOG_LEVEL")]);
    for (const raw of ["0", "-5", "1.5", "20s", "soon"]) {
      expect(
        problemsOf({
          FS_SECRET_KEY: SECRET_KEY,
          SHUTDOWN_TIMEOUT_SECONDS: raw,
        }),
      ).toEqual([expect.stringContaining("SHUTDOWN_TIMEOUT_SECONDS")]);
    }
  });

  it("reports every problem at once", () => {
    const problems = problemsOf({
      PORT: "70000",
      FS_BACKEND: "backend",
      LOG_LEVEL: "loud",
      SHUTDOWN_TIMEOUT_SECONDS: "0",
    });
    expect(problems).toHaveLength(5);
    expect(() => loadConfig({ PORT: "70000" })).toThrow(
      /invalid configuration: .*PORT.*; .*FS_SECRET_KEY/,
    );
  });
});

describe("sdkOptions", () => {
  it("sets every SDK option in code and hands the SDK no environment", () => {
    const { log } = recordingLog();
    const options = sdkOptions(
      loadConfig({
        FS_SECRET_KEY: SECRET_KEY,
        FS_BACKEND: "backend",
        FS_ENVIRONMENT: "pr-42",
        FS_CORE_URL: "https://api.example.test",
        HOSTNAME: "replica-1",
      }),
      log,
    );
    expect(options).toEqual({
      secretKey: SECRET_KEY,
      logger: log,
      env: {},
      coreUrl: "https://api.example.test",
      backend: "backend",
      environment: "pr-42",
      instanceId: "replica-1",
    });
  });

  it("leaves out what is not configured", () => {
    const { log } = recordingLog();
    expect(sdkOptions(loadConfig({ FS_SECRET_KEY: SECRET_KEY }), log)).toEqual({
      secretKey: SECRET_KEY,
      logger: log,
      env: {},
    });
  });
});

describe("loadAndCompareRoutes", () => {
  it("loads the configuration, compares the app's routes and logs the result", async () => {
    const { log, lines } = recordingLog();
    const calls: unknown[] = [];
    const app = { name: "the app" };

    for (const inSync of [true, false]) {
      await loadAndCompareRoutes(
        {
          ensureBootstrapped: async () => {
            calls.push("bootstrap");
            return {} as never;
          },
          ready: async (compared?: unknown) => {
            calls.push(compared);
            return { inSync } as never;
          },
        },
        app,
        log,
      );
    }

    // The configuration loads first, then the app itself is compared.
    expect(calls).toEqual(["bootstrap", app, "bootstrap", app]);
    expect(lines).toEqual([
      expect.objectContaining({ msg: "routes compared", routes_in_sync: true }),
      expect.objectContaining({
        msg: "routes compared",
        routes_in_sync: false,
      }),
    ]);
  });

  it("logs null when the comparison could not complete", async () => {
    const { log, lines } = recordingLog();

    await loadAndCompareRoutes(
      {
        ensureBootstrapped: async () => ({}) as never,
        ready: async () => null,
      },
      {},
      log,
    );

    expect(lines).toEqual([
      expect.objectContaining({ msg: "routes compared", routes_in_sync: null }),
    ]);
  });

  it("passes a failed load on, so it is tried again", async () => {
    const { log, lines } = recordingLog();

    await expect(
      loadAndCompareRoutes(
        {
          ensureBootstrapped: async () => {
            throw new Error("unreachable");
          },
          ready: async () => null,
        },
        {},
        log,
      ),
    ).rejects.toThrow("unreachable");
    expect(lines).toEqual([]);
  });
});

describe("loadUntilReady", () => {
  it("keeps trying until the configuration loads, then stops", async () => {
    const { log, lines } = recordingLog();
    const waits: number[] = [];
    let attempts = 0;
    const loaded = await loadUntilReady({
      load: async () => {
        attempts += 1;
        if (attempts < 4) {
          throw Object.assign(new Error("no backend configured"), {
            code: "no_backend",
          });
        }
      },
      log,
      signal: new AbortController().signal,
      delaysMs: [10, 20],
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    expect(loaded).toBe(true);
    expect(attempts).toBe(4);
    // The last delay repeats once the list runs out.
    expect(waits).toEqual([10, 20, 20]);
    const warnings = lines.filter((line) => line.level === "warn");
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toMatchObject({
      code: "no_backend",
      attempt: 1,
      retry_in_ms: 10,
    });
    expect(String(warnings[0]?.msg)).toContain("no backend configured");
    expect(lines.at(-1)).toMatchObject({ level: "info", msg: "ready" });
  });

  it("tells the readiness probe how each attempt ended", async () => {
    const { log } = recordingLog();
    const readiness = new Readiness();
    const failures: unknown[] = [
      Object.assign(new Error("the key was rejected"), {
        code: ErrorCode.INVALID_TOKEN,
      }),
      Object.assign(new Error("no backend configured"), {
        code: ErrorCode.JWKS_UNAVAILABLE,
      }),
    ];
    const seen: (NotReadyCode | null)[] = [readiness.notReady(false)];
    const loaded = await loadUntilReady({
      load: async () => {
        const failure = failures.shift();
        if (failure !== undefined) throw failure;
      },
      log,
      signal: new AbortController().signal,
      readiness,
      sleep: async () => {
        seen.push(readiness.notReady(false));
      },
    });

    expect(loaded).toBe(true);
    expect(seen).toEqual([
      NotReadyCode.STARTING,
      NotReadyCode.KEY_REJECTED,
      NotReadyCode.UNAVAILABLE,
    ]);
    // Loaded: the SDK's own answer is the only thing left to follow.
    expect(readiness.notReady(true)).toBeNull();
  });

  it("stops trying once the process is stopping", async () => {
    const { log } = recordingLog();
    const stopping = new AbortController();
    let attempts = 0;
    const loaded = await loadUntilReady({
      load: async () => {
        attempts += 1;
        throw new Error("unreachable");
      },
      log,
      signal: stopping.signal,
      sleep: async () => {
        if (attempts === 2) stopping.abort();
      },
    });

    expect(loaded).toBe(false);
    expect(attempts).toBe(2);
  });

  it("wakes from its own wait when the process is stopping", async () => {
    const { log } = recordingLog();
    const stopping = new AbortController();
    const loaded = loadUntilReady({
      load: async () => {
        // The real wait below would last an hour; the abort ends it.
        queueMicrotask(() => stopping.abort());
        throw new Error("unreachable");
      },
      log,
      signal: stopping.signal,
      delaysMs: [60 * 60 * 1000],
    });

    await expect(loaded).resolves.toBe(false);
  });
});

describe("stopGracefully", () => {
  /** A server double that records the order things happen in. */
  function fakeServer(events: string[]) {
    let finish: (error?: Error) => void = () => {};
    return {
      server: {
        close(callback: (error?: Error) => void) {
          events.push("stop accepting");
          finish = callback;
        },
        closeAllConnections() {
          events.push("close connections");
          finish();
        },
      },
      requestsFinish() {
        events.push("requests finished");
        finish();
      },
    };
  }

  it("lets requests finish before it waits for their usage", async () => {
    const { log, lines } = recordingLog();
    const events: string[] = [];
    const { server, requestsFinish } = fakeServer(events);
    const stopped = stopGracefully({
      server,
      flush: async () => {
        events.push("usage delivered");
      },
      timeoutMs: 60_000,
      log,
    });
    requestsFinish();

    await expect(stopped).resolves.toBe(true);
    expect(events).toEqual([
      "stop accepting",
      "requests finished",
      "usage delivered",
    ]);
    expect(lines).toEqual([]);
  });

  it("closes requests that outlive the budget and still waits for usage", async () => {
    const { log, lines } = recordingLog();
    const events: string[] = [];
    const { server } = fakeServer(events);
    // No time for requests at all: the whole (tiny) budget is over at once.
    const stopped = await stopGracefully({
      server,
      flush: async () => {
        events.push("usage delivered");
      },
      timeoutMs: 0,
      log,
    });

    expect(stopped).toBe(false);
    expect(events).toEqual([
      "stop accepting",
      "close connections",
      "usage delivered",
    ]);
    expect(lines.map((line) => line.level)).toEqual(["warn"]);
  });

  it("gives up on usage that outlives the budget", async () => {
    const { log, lines } = recordingLog();
    const events: string[] = [];
    const { server, requestsFinish } = fakeServer(events);
    const stopped = stopGracefully({
      server,
      // Never settles: the budget, not the delivery, ends the wait.
      flush: () => new Promise(() => {}),
      timeoutMs: 20,
      log,
    });
    requestsFinish();

    await expect(stopped).resolves.toBe(false);
    expect(lines.map((line) => line.msg)).toEqual([
      "usage still being delivered at the shutdown timeout",
    ]);
  });

  it("keeps part of the budget back for usage", () => {
    expect(USAGE_RESERVE_MS).toBeGreaterThan(0);
    expect(USAGE_RESERVE_MS).toBeLessThan(20_000);
  });
});
