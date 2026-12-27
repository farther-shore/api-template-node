import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import {
  ErrorCode,
  FartherShoreError,
  type FartherShoreInstance,
  type FartherShoreRequestContext,
  requireMember,
} from "@farthershore/backend";
import { greet, MessageTooLongError } from "./example.js";
import { createLog, type Log } from "./logs.js";
import { Readiness } from "./readiness.js";

// The verified context is a GUARANTEED presence on the request: the strict
// fs.middleware() attaches it before any handler runs (a missing/invalid
// signature or context is rejected fail-closed). So `fartherShore` is
// NON-OPTIONAL here — read `ctx.principal` without optional-chaining.
type VerifiedRequest = Request & {
  fartherShore: FartherShoreRequestContext;
  rawBody?: Uint8Array;
};

/** This service's own error code, answered with 422. */
const MESSAGE_TOO_LONG = "message_too_long";

/** This service's own error code, answered with 404: no route serves the path. */
const NOT_FOUND = "not_found";

/** The liveness probe. */
const HEALTH_PATH = "/healthz";

/** The readiness probe. */
const READY_PATH = "/readyz";

/** The example route. */
const EXAMPLE_PATH = "/v1/example";

/**
 * Builds the Express app.
 *
 * @param fs The FartherShore SDK instance that verifies every request.
 * @param log Where the request log and handler failures go. Errors only by
 *   default, which keeps a test run quiet.
 * @param readiness What startup and shutdown tell `GET /readyz`. The default
 *   is a service that has not tried to load its configuration yet.
 */
export function buildApp(
  fs: FartherShoreInstance,
  log: Log = createLog("error"),
  readiness: Readiness = new Readiness(),
): express.Express {
  const app = express();

  // The two probes are open: a host calls them directly, never through the
  // gateway. They are mounted before verification and before the request log,
  // and as middleware, not routes: startup compares this app's routes with the
  // ones the business declares, and the probes are not part of the business.
  app.use(probes(fs, readiness));

  app.use((req, res, next) => {
    const started = performance.now();
    // Read now: a middleware mounted on a path shortens req.path while it runs.
    const path = req.path;
    res.on("finish", () => {
      log.info("request", {
        method: req.method,
        path,
        status: res.statusCode,
        duration_ms: Math.round(performance.now() - started),
      });
    });
    next();
  });

  // Verification is mandatory: every request is verified fail-closed, and the
  // middleware STRIPS every inbound x-fs-* header before the handler runs, so
  // the verified req.fartherShore context is the only identity source a handler
  // can read.
  //
  // Mount it before any body parser. It reads the request body itself (up to
  // the platform's 10 MiB limit), verifies those exact bytes, then hands you
  // the bytes as req.rawBody and a parsed req.body. Uploads and event streams
  // are left unread for the handler to stream.
  app.use(fs.middleware());

  app.post(
    EXAMPLE_PATH,
    // fs.handler runs this only with a GUARANTEED verified context — `ctx` is a
    // non-optional FartherShoreRequestContext, and `req` is narrowed to a
    // VerifiedRequest (fartherShore present) for direct reads.
    fs.handler(async (ctx, req: VerifiedRequest, res: Response) => {
      // `ctx` is the GUARANTEED verified context — fs.handler only runs it with
      // a present context (else 401). Identity comes ONLY from here; the
      // middleware already stripped every inbound x-fs-* header, so a spoofed
      // identity/metering header is not even readable in this handler.
      //
      // The consumer principal is the verified subject behind the request:
      // `member` (a person — a portal session or a personal key) carries
      // `memberId`; `service` (an org-owned service account) carries
      // `serviceAccountId`. On a route the gateway restricts to members
      // (`requireMember: true`), narrow to the member arm with requireMember(ctx)
      // — it throws `member_subject_required` (403) for service traffic — and
      // key per-user data on the verified memberId.
      const { memberId } = requireMember(ctx);

      let message: string;
      try {
        message = greet(messageFrom(req.body));
      } catch (error) {
        if (!(error instanceof MessageTooLongError)) throw error;
        // Refused before anything is reported: a refusal uses nothing.
        res
          .status(422)
          .json({ error: MESSAGE_TOO_LONG, message: error.message });
        return;
      }
      const payload = {
        message,
        // Scope per-user data on the verified member id, never a plaintext header.
        memberId,
        org: ctx.principal.org.id,
        planId: planIdFromContext(ctx),
      };

      // ONE reporting verb. Report only measurements your business/business.ts
      // declares beyond the built-in request count (tokens, compute seconds, …);
      // the gateway already counts requests, so never report `requests` here.
      // No identity argument: `ctx` already carries the served identity. No
      // transport choice either — reported BEFORE res.json() this rides signed
      // response headers; report it after a stream ends and the SDK sends it
      // over the post-stream channel instead.
      await ctx.report({
        meter: "example_units",
        values: { example_units: 1 },
      });
      res.status(200).json(payload);
    }),
  );

  // A verified request with a method the route does not take. Add one of
  // these under each route you declare.
  app.use(EXAMPLE_PATH, onlyMethods("POST"));

  // A verified request for a path no route serves.
  app.use((_req, res) => {
    res.status(404).json({ error: NOT_FOUND });
  });

  // Anything a handler threw that is not the SDK's own error: log it, and tell
  // the caller nothing about it. Express needs all four parameters to treat
  // this as the error handler.
  app.use((error: unknown, req: Request, res: Response, next: NextFunction) => {
    log.error("request failed", {
      method: req.method,
      path: req.path,
      error: String(error),
    });
    if (res.headersSent) {
      next(error);
      return;
    }
    res.status(500).json({ error: ErrorCode.INTERNAL_ERROR });
  });

  return app;
}

/**
 * Answers the two probes. `GET /healthz` is always 200 while the process
 * runs. `GET /readyz` is 200 once the SDK has loaded its configuration: until
 * then every verified route refuses requests, so a host should send no
 * traffic here. A 503 names its cause with one word of `NotReadyCode` and
 * nothing else: the probe is open, so the detail stays in the log. Anything
 * else goes on to verification.
 */
function probes(
  fs: FartherShoreInstance,
  readiness: Readiness,
): RequestHandler {
  return (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      next();
      return;
    }
    if (req.path === HEALTH_PATH) {
      res.status(200).json({ ok: true });
      return;
    }
    if (req.path === READY_PATH) {
      const code = readiness.notReady(fs.health().verification);
      if (code === null) {
        res.status(200).json({ ready: true });
        return;
      }
      res.status(503).json({ ready: false, error: code });
      return;
    }
    next();
  };
}

/**
 * Mounted on a route's path after the route itself, so it only sees a request
 * whose method the route did not take: 405 with the methods it does take. A
 * longer path under the same prefix goes on to the 404 below.
 */
function onlyMethods(...allowed: string[]): RequestHandler {
  return (req, res, next) => {
    if (req.path !== "/") {
      next();
      return;
    }
    res
      .status(405)
      .set("Allow", allowed.join(", "))
      .json({ error: ErrorCode.METHOD_NOT_ALLOWED });
  };
}

/**
 * The optional `message` of the request body. The middleware has already
 * parsed the body by its content type: no body at all is fine, anything but a
 * JSON object with a string `message` (or none) is not the JSON this route
 * takes. Fields it does not know are ignored.
 */
function messageFrom(body: unknown): string | undefined {
  if (body === undefined) return undefined;
  if (!isJsonObject(body)) throw invalidJson("the body is not a JSON object");
  const message = body.message;
  if (message === undefined || message === null) return undefined;
  if (typeof message !== "string") {
    throw invalidJson("message is not a string");
  }
  return message;
}

function isJsonObject(body: unknown): body is Record<string, unknown> {
  return (
    typeof body === "object" &&
    body !== null &&
    !Array.isArray(body) &&
    !(body instanceof Uint8Array)
  );
}

/** Answered by `fs.handler` with 400 and the SDK's own `invalid_json` code. */
function invalidJson(reason: string): FartherShoreError {
  return new FartherShoreError(ErrorCode.INVALID_JSON, reason);
}

/** The plan the caller is on. Empty when the request carries none. */
function planIdFromContext(ctx: FartherShoreRequestContext): string {
  return ctx.signedContext?.compiledPlanId ?? "";
}
