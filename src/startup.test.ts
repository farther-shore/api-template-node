import { describe, expect, it } from "vitest";

import { DEFAULT_PORT, loadConfig, resolvePort } from "./config.js";
import {
  bootstrapFailureMessage,
  describeBootstrapFailure,
  missingSecretKeyMessage,
} from "./startup.js";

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

  it("never yields NaN or an out-of-range port", () => {
    expect(resolvePort({ PORT: "not-a-port" })).toBe(3000);
    expect(resolvePort({ PORT: "70000" })).toBe(3000);
    expect(resolvePort({ PORT: "-1" })).toBe(3000);
    expect(resolvePort({ PORT: "3000.5" })).toBe(3000);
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
        NODE_ENV: "production",
      }),
    ).toEqual({
      host: "127.0.0.1",
      port: 8080,
      secretKey: "fsrt_test_abc",
      backend: "backend",
      environment: "pr-42",
      databaseUrl: "postgres://local/pr42",
      apiUrl: "https://api.example.test",
      production: true,
    });
    expect(loadConfig({ FS_SECRET_KEY: "" })).toEqual({
      host: "127.0.0.1",
      port: 3000,
      secretKey: undefined,
      backend: undefined,
      environment: undefined,
      databaseUrl: undefined,
      apiUrl: undefined,
      production: false,
    });
  });

  it("warns about a missing secret key only when it is missing", () => {
    expect(missingSecretKeyMessage(loadConfig({}))).toContain("FS_SECRET_KEY");
    expect(
      missingSecretKeyMessage(loadConfig({ FS_SECRET_KEY: "fsrt_test_abc" })),
    ).toBeNull();
  });
});
