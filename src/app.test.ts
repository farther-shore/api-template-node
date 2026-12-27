import { Readable, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  createExpressHandler,
  ErrorCode,
  METERING_PAYLOAD_HEADER,
  METERING_SIGNATURE_HEADER,
  type FartherShoreInstance,
} from "@farthershore/backend";
import { reflectRoutes } from "@farthershore/backend/reflect";
import { createDevRuntime } from "@farthershore/backend/testing";
import { buildApp } from "./app.js";
import { createLog } from "./logs.js";
import { NotReadyCode, Readiness } from "./readiness.js";

const usageEnv = {
  FS_SECRET_KEY: "fsrt_live_test_00000000000000000000000000000000",
};

type AppResponse = {
  status: number;
  body: unknown;
  headers: Record<string, string | number | readonly string[]>;
};

type MockResponse = Writable & {
  statusCode: number;
  headers: Record<string, string | number | readonly string[]>;
  setHeader(name: string, value: string | number | readonly string[]): void;
  getHeader(name: string): string | number | readonly string[] | undefined;
  removeHeader(name: string): void;
  writeHead(
    code: number,
    headers?: Record<string, string | number | readonly string[]>,
  ): MockResponse;
};

async function requestApp(
  app: ReturnType<typeof buildApp>,
  {
    method,
    path,
    body,
    headers = {},
  }: {
    method: string;
    path: string;
    body?: string;
    headers?: Record<string, string>;
  },
): Promise<AppResponse> {
  const requestHeaders: Record<string, string> = { host: "localhost" };
  const bodyChunks: Buffer[] = [];
  if (body) {
    const bodyBuffer = Buffer.from(body);
    bodyChunks.push(bodyBuffer);
    requestHeaders["content-length"] = String(bodyBuffer.byteLength);
  }
  const req = Readable.from(bodyChunks);
  Object.assign(req, {
    method,
    url: path,
    originalUrl: path,
    headers: normalizeHeaders({
      ...requestHeaders,
      ...headers,
    }),
    socket: { encrypted: false },
  });

  const chunks: Buffer[] = [];
  // Express re-parents `res` onto http.ServerResponse.prototype, so once the
  // stream finishes, autoDestroy would run OutgoingMessage.destroy — which on
  // Node >= 24 reads internal fields (outputData) only a real ServerResponse
  // owns. The mock never needs destroying; keep its lifecycle at `finish`.
  const res = new Writable({
    autoDestroy: false,
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  }) as MockResponse;
  res.statusCode = 200;
  res.headers = {};
  res.setHeader = (name, value) => {
    res.headers[name.toLowerCase()] = value;
  };
  res.getHeader = (name) => res.headers[name.toLowerCase()];
  res.removeHeader = (name) => {
    delete res.headers[name.toLowerCase()];
  };
  res.writeHead = (code, responseHeaders = {}) => {
    res.statusCode = code;
    for (const [name, value] of Object.entries(responseHeaders)) {
      res.setHeader(name, value);
    }
    return res;
  };
  const originalEnd = res.end.bind(res);
  res.end = ((chunk?: unknown, encoding?: BufferEncoding, cb?: () => void) => {
    if (chunk) chunks.push(Buffer.from(chunk as string | Uint8Array));
    return originalEnd(undefined, encoding, cb);
  }) as MockResponse["end"];

  return await new Promise<AppResponse>((resolve, reject) => {
    res.on("finish", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      let responseBody: unknown = undefined;
      if (text) responseBody = JSON.parse(text) as unknown;
      resolve({
        status: res.statusCode,
        body: responseBody,
        headers: res.headers,
      });
    });
    app.handle(req, res, (error) => {
      if (error) reject(error);
    });
  });
}

function normalizeHeaders(
  headers: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
}

/** Send one request the simulated gateway signed for the owner persona. */
async function sendSigned(
  contentType: string,
  body?: string,
): Promise<AppResponse> {
  process.env.FS_SECRET_KEY = usageEnv.FS_SECRET_KEY;
  const runtime = createDevRuntime({ mode: "simulated" });
  const app = buildApp(runtime.fs);
  const spec: { method: string; path: string; body?: Uint8Array } = {
    method: "POST",
    path: "/v1/example",
  };
  if (body !== undefined) spec.body = new TextEncoder().encode(body);
  const signedHeaders = await runtime.asPersona("owner").headers(spec);
  const request: Parameters<typeof requestApp>[1] = {
    method: "POST",
    path: "/v1/example",
    headers: { "content-type": contentType, ...signedHeaders },
  };
  if (body !== undefined) request.body = body;
  return requestApp(app, request);
}

/** An SDK stand-in that verifies nothing, to reach what sits behind it. */
function passThrough(): FartherShoreInstance {
  type Next = (error?: unknown) => void;
  return {
    middleware: () => (_req: unknown, _res: unknown, next: Next) => next(),
    handler: createExpressHandler,
    health: () => ({ verification: true }),
  } as unknown as FartherShoreInstance;
}

/** An SDK stand-in that has not loaded its configuration. */
function notReadySdk(): FartherShoreInstance {
  return {
    middleware: () => () => {
      throw new Error("a probe must not pass through fs.middleware()");
    },
    handler: createExpressHandler,
    health: () => ({ verification: false }),
  } as unknown as FartherShoreInstance;
}

describe("api template app", () => {
  it("serves healthz without FartherShore verification", async () => {
    // The middleware FACTORY is invoked once at mount time (that's normal);
    // the guarantee under test is that a /healthz REQUEST never flows through
    // the returned verification handler.
    const fs = {
      middleware: vi.fn(() => () => {
        throw new Error("healthz must not pass through fs.middleware()");
      }),
      handler: createExpressHandler,
    } as unknown as FartherShoreInstance;
    const app = buildApp(fs);

    const res = await requestApp(app, {
      method: "GET",
      path: "/healthz",
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("answers readyz 503 until the SDK has its configuration, then 200", async () => {
    process.env.FS_SECRET_KEY = usageEnv.FS_SECRET_KEY;
    const runtime = createDevRuntime({ mode: "simulated" });
    const app = buildApp(runtime.fs);

    const before = await requestApp(app, { method: "GET", path: "/readyz" });
    expect(before.status).toBe(503);
    expect(before.body).toEqual({ ready: false, error: "starting" });
    // Not ready is not unhealthy: the process is up and says so.
    const alive = await requestApp(app, { method: "GET", path: "/healthz" });
    expect(alive.status).toBe(200);

    await runtime.fs.ensureBootstrapped();

    const after = await requestApp(app, { method: "GET", path: "/readyz" });
    expect(after.status).toBe(200);
    expect(after.body).toEqual({ ready: true });
  });

  it("names why readyz is not ready with one word and nothing else", async () => {
    const rejected = Object.assign(
      new Error("FS_SECRET_KEY was rejected (HTTP 401): fsrt_live_abc"),
      { code: ErrorCode.INVALID_TOKEN },
    );
    const refused = Object.assign(
      new Error("bootstrap returned HTTP 409: https://platform.test be_123"),
      { code: ErrorCode.JWKS_UNAVAILABLE },
    );
    const causes: [string, (readiness: Readiness) => void, NotReadyCode][] = [
      ["no attempt has finished", () => {}, NotReadyCode.STARTING],
      [
        "the platform refused the secret key",
        (readiness) => readiness.loadFailed(rejected),
        NotReadyCode.KEY_REJECTED,
      ],
      [
        "the load failed for any other reason",
        (readiness) => readiness.loadFailed(refused),
        NotReadyCode.UNAVAILABLE,
      ],
      [
        "an untyped failure",
        (readiness) => readiness.loadFailed("boom"),
        NotReadyCode.UNAVAILABLE,
      ],
      [
        "the SDK stopped being ready after it loaded",
        (readiness) => readiness.loaded(),
        NotReadyCode.UNAVAILABLE,
      ],
      [
        "the process is stopping",
        (readiness) => {
          readiness.loadFailed(rejected);
          readiness.stop();
        },
        NotReadyCode.STOPPING,
      ],
    ];
    for (const [name, arrange, code] of causes) {
      const readiness = new Readiness();
      arrange(readiness);
      const app = buildApp(notReadySdk(), createLog("error"), readiness);

      const res = await requestApp(app, { method: "GET", path: "/readyz" });

      expect(res.status, name).toBe(503);
      // The whole body: no message, id, URL or key fragment rides along.
      expect(res.body, name).toEqual({ ready: false, error: code });
    }
    // The words on the wire, which the CLI and the other templates share.
    expect(Object.values(NotReadyCode).sort()).toEqual([
      "key_rejected",
      "starting",
      "stopping",
      "unavailable",
    ]);
  });

  it("answers readyz 503 stopping once the process is told to stop, even when the SDK is ready", async () => {
    const readiness = new Readiness();
    readiness.loaded();
    const app = buildApp(passThrough(), createLog("error"), readiness);

    const serving = await requestApp(app, { method: "GET", path: "/readyz" });
    expect(serving.status).toBe(200);
    expect(serving.body).toEqual({ ready: true });

    readiness.stop();

    const stopping = await requestApp(app, { method: "GET", path: "/readyz" });
    expect(stopping.status).toBe(503);
    expect(stopping.body).toEqual({ ready: false, error: "stopping" });
    // Stopping is not unhealthy: the process is still finishing requests.
    const alive = await requestApp(app, { method: "GET", path: "/healthz" });
    expect(alive.status).toBe(200);
  });

  it("serves readyz without FartherShore verification", async () => {
    const fs = {
      middleware: vi.fn(() => () => {
        throw new Error("readyz must not pass through fs.middleware()");
      }),
      handler: createExpressHandler,
      health: () => ({ verification: true }),
    } as unknown as FartherShoreInstance;

    const res = await requestApp(buildApp(fs), {
      method: "GET",
      path: "/readyz",
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ready: true });
  });

  it("answers HEAD on a probe like GET, without a body", async () => {
    const fs = {
      middleware: vi.fn(() => () => {
        throw new Error("a probe must not pass through fs.middleware()");
      }),
      handler: createExpressHandler,
      health: () => ({ verification: false }),
    } as unknown as FartherShoreInstance;
    const app = buildApp(fs);

    const live = await requestApp(app, { method: "HEAD", path: "/healthz" });
    expect(live.status).toBe(200);
    expect(live.body).toBeUndefined();

    const ready = await requestApp(app, { method: "HEAD", path: "/readyz" });
    expect(ready.status).toBe(503);
    expect(ready.body).toBeUndefined();
  });

  it("answers a handler failure with a JSON 500 that says nothing about it", async () => {
    const lines: Record<string, unknown>[] = [];
    const log = createLog("debug", (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    });
    type Next = (error?: unknown) => void;
    const fs = {
      middleware: () => (_req: unknown, _res: unknown, next: Next) => next(),
      handler: () => (_req: unknown, _res: unknown, next: Next) =>
        next(new Error("database password is hunter2")),
    } as unknown as FartherShoreInstance;

    const res = await requestApp(buildApp(fs, log), {
      method: "POST",
      path: "/v1/example",
    });

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "internal_error" });
    expect(lines).toContainEqual(
      expect.objectContaining({ level: "error", msg: "request failed" }),
    );
    // One request line for the route, in the same structured form.
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: "info",
        msg: "request",
        method: "POST",
        path: "/v1/example",
        status: 500,
      }),
    );
  });

  it("keeps the probes out of the request log", async () => {
    const lines: string[] = [];
    const fs = {
      middleware: () => () => {},
      handler: createExpressHandler,
      health: () => ({ verification: false }),
    } as unknown as FartherShoreInstance;
    const app = buildApp(
      fs,
      createLog("debug", (line) => lines.push(line)),
    );

    await requestApp(app, { method: "GET", path: "/healthz" });
    await requestApp(app, { method: "GET", path: "/readyz" });

    expect(lines).toEqual([]);
  });

  it("answers a path no route serves with a JSON 404", async () => {
    const app = buildApp(passThrough());

    for (const request of [
      { method: "POST", path: "/v1/does-not-exist" },
      { method: "GET", path: "/" },
      { method: "POST", path: "/v1/example/more" },
      // A probe is GET or HEAD on its exact path: any other method there is
      // a path no route serves.
      { method: "POST", path: "/healthz" },
      { method: "POST", path: "/readyz" },
    ]) {
      const res = await requestApp(app, request);

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "not_found" });
    }
  });

  it("answers a method the route does not take with a JSON 405", async () => {
    const lines: Record<string, unknown>[] = [];
    const log = createLog("debug", (line) => {
      lines.push(JSON.parse(line) as Record<string, unknown>);
    });
    const app = buildApp(passThrough(), log);

    for (const method of ["GET", "PUT", "DELETE"]) {
      const res = await requestApp(app, { method, path: "/v1/example" });

      expect(res.status).toBe(405);
      expect(res.body).toEqual({ error: ErrorCode.METHOD_NOT_ALLOWED });
      expect(res.headers.allow).toBe("POST");
    }
    // The request log names the path that was asked for.
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).toMatchObject({
        msg: "request",
        path: "/v1/example",
        status: 405,
      });
    }
  });

  it("refuses an unsigned request before it can learn what exists", async () => {
    process.env.FS_SECRET_KEY = usageEnv.FS_SECRET_KEY;
    const runtime = createDevRuntime({ mode: "simulated" });
    await runtime.fs.ensureBootstrapped();
    const app = buildApp(runtime.fs);

    for (const request of [
      { method: "POST", path: "/v1/does-not-exist" },
      { method: "GET", path: "/v1/example" },
      { method: "POST", path: "/healthz" },
      { method: "POST", path: "/readyz" },
      { method: "DELETE", path: "/healthz" },
    ]) {
      const res = await requestApp(app, request);

      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ error: ErrorCode.MISSING_SIGNATURE });
    }
  });

  it("lists only the routes the business declares for the startup comparison", () => {
    process.env.FS_SECRET_KEY = usageEnv.FS_SECRET_KEY;
    const runtime = createDevRuntime({ mode: "simulated" });

    // The probes and the 404 and 405 answers are middleware, so they are not
    // compared with the business's routes.
    expect(reflectRoutes(buildApp(runtime.fs))).toEqual([
      { method: "POST", path: "/v1/example" },
    ]);
  });

  it("verifies a real signed JSON request and reports custom usage", async () => {
    process.env.FS_SECRET_KEY = usageEnv.FS_SECRET_KEY;
    const runtime = createDevRuntime({ mode: "simulated" });
    const app = buildApp(runtime.fs);
    const body = JSON.stringify({ message: "pong" });
    const signedHeaders = await runtime.asPersona("owner").headers({
      method: "POST",
      path: "/v1/example",
      body: new TextEncoder().encode(body),
    });

    const res = await requestApp(app, {
      method: "POST",
      path: "/v1/example",
      headers: {
        "content-type": "application/json",
        ...signedHeaders,
      },
      body,
    });

    expect(res.status).toBe(200);
    // Identity is single-sourced from the verified cv=2 context: the owner
    // persona is a member session, so requireMember(ctx) yields its memberId and
    // the org/plan come from the signed claims — never a plaintext header.
    expect(res.body).toEqual({
      message: "pong",
      memberId: "user_owner",
      org: "org_dev",
      planId: "plan_dev",
    });
    // ctx.report() ran BEFORE res.json(), so the measurement rode signed
    // in-band headers — no identity argument and no transport choice in the
    // handler. The gateway verifies, settles, and strips these on the way out.
    const meteringPayload = res.headers[METERING_PAYLOAD_HEADER];
    expect(JSON.parse(String(meteringPayload))).toMatchObject({
      method: "POST",
      path: "/v1/example",
      measurementsVersion: 1,
      measurements: [{ meter: "example_units", values: { example_units: 1 } }],
    });
    expect(res.headers[METERING_SIGNATURE_HEADER]).toEqual(expect.any(String));
  });

  // The app mounts no body parser: fs.middleware() reads the body, verifies
  // those exact bytes, and hands the handler a parsed req.body.
  it("verifies the raw JSON bytes and parses them after verification", async () => {
    const res = await sendSigned("application/json", '{"message":"pong"}');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ message: "pong" });
  });

  it("verifies a text/plain body, then refuses it as not JSON", async () => {
    // The bytes are verified whatever their type; the example route itself
    // takes a JSON object, so a verified text body is answered 400.
    const res = await sendSigned("text/plain", "plain payload");

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "invalid_json" });
  });

  it("accepts a payload above 1 MB (the platform allows up to 10 MB)", async () => {
    // Regression: a local "1mb" parser limit 413'd gateway-signed payloads the
    // platform contract permits. The padding is a field the route ignores.
    const res = await sendSigned(
      "application/json",
      JSON.stringify({ message: "pong", padding: "x".repeat(2 * 1024 * 1024) }),
    );

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ message: "pong" });
  });

  it("refuses a payload above the platform's 10 MB limit", async () => {
    const res = await sendSigned(
      "text/plain",
      "x".repeat(10 * 1024 * 1024 + 1),
    );

    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ error: "body_too_large" });
  });

  it("serves a request with an empty body", async () => {
    const res = await sendSigned("application/json");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ message: "Hello" });
  });

  it("returns 400 for invalid JSON after verification", async () => {
    const res = await sendSigned("application/json", '{"message":');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "invalid_json" });
  });

  it("returns 400 for JSON of the wrong shape", async () => {
    for (const body of ['{"message":42}', '["pong"]', '"pong"']) {
      const res = await sendSigned("application/json", body);

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: "invalid_json" });
      // A refusal reports no usage.
      expect(res.headers[METERING_PAYLOAD_HEADER]).toBeUndefined();
    }
  });

  it("trims the message and greets with Hello when it is blank", async () => {
    const trimmed = await sendSigned(
      "application/json",
      '{"message":"  hi  "}',
    );
    expect(trimmed.status).toBe(200);
    expect(trimmed.body).toMatchObject({ message: "hi" });

    for (const body of ['{"message":"   "}', '{"message":null}', "{}"]) {
      const blank = await sendSigned("application/json", body);
      expect(blank.status).toBe(200);
      expect(blank.body).toMatchObject({ message: "Hello" });
    }
  });

  it("refuses a message over 280 characters with 422 and no usage", async () => {
    // Characters, not bytes: 280 two-byte characters are allowed.
    const atLimit = await sendSigned(
      "application/json",
      JSON.stringify({ message: "é".repeat(280) }),
    );
    expect(atLimit.status).toBe(200);

    const over = await sendSigned(
      "application/json",
      JSON.stringify({ message: "é".repeat(281) }),
    );
    expect(over.status).toBe(422);
    expect(over.body).toEqual({
      error: "message_too_long",
      message: "message must be 280 characters or fewer",
    });
    expect(over.headers[METERING_PAYLOAD_HEADER]).toBeUndefined();
  });

  it("refuses a body that differs from the signed bytes", async () => {
    process.env.FS_SECRET_KEY = usageEnv.FS_SECRET_KEY;
    const runtime = createDevRuntime({ mode: "simulated" });
    const app = buildApp(runtime.fs);
    const signedHeaders = await runtime.asPersona("owner").headers({
      method: "POST",
      path: "/v1/example",
      body: new TextEncoder().encode('{"message":"signed"}'),
    });

    const res = await requestApp(app, {
      method: "POST",
      path: "/v1/example",
      headers: { "content-type": "application/json", ...signedHeaders },
      body: '{"message":"forged"}',
    });

    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ error: "body_hash_mismatch" });
  });
});
