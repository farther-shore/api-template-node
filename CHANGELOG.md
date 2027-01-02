# Changelog

## [Unreleased]

## [0.5.4] - 2027-01-01

- Use `@farthershore/backend` 0.36.1, with newer development tools.

## [0.5.3] - 2027-01-01

- A missing `FS_SECRET_KEY` is answered with the command that creates one, `farthershore backends keys create <business> --for all`. A business has no secret key until one is created.

## [0.5.2] - 2026-12-29

- Use Express 5.3, with newer development tools.

## [0.5.1] - 2026-12-28

- Use @farthershore/backend 0.36.0, which can record analytics events with `track`.

## [0.5.0] - 2026-12-25

- Use @farthershore/backend 0.35.0. It needs Node.js 22.12 or later (`engines.node`).
- `src/app.ts` mounts no body parser. `fs.middleware()` reads the body up to the platform's 10 MiB limit, verifies it, and sets `req.body` and `req.rawBody`.
- Add `GET /readyz`: `200 {"ready":true}` once the SDK has loaded its configuration, `503 {"ready":false,"error":"<code>"}` until then and while stopping, where the code is `starting`, `key_rejected`, `unavailable` or `stopping`. The answer carries nothing else; the reason in full is in the logs. `GET /healthz` is unchanged.
- `src/readiness.ts` holds those four words. `buildApp` takes a `Readiness` as its third argument, and `loadUntilReady` takes one as `readiness`.
- Startup loads the SDK's configuration in the background and tries again until it succeeds, instead of trying once.
- **Breaking:** `FS_SECRET_KEY` is required everywhere; the service no longer starts without it outside production. A malformed `PORT` stops the service instead of falling back to 3000, and `FS_BACKEND` without `FS_ENVIRONMENT` is reported by `src/config.ts`.
- `HOST` is now applied: set it to listen on one interface, such as `127.0.0.1` behind a private tunnel. It was read and never used. Without it the service listens on every interface, as it always has; the documented default of `127.0.0.1` was never in effect.
- `src/index.ts` passes `backend`, `environment` and `instanceId` (from `HOSTNAME`) to the SDK in code, and the SDK reads no environment variable itself.
- Add `LOG_LEVEL` and JSON logs, one object per line on standard error, with a line per request.
- Add `SHUTDOWN_TIMEOUT_SECONDS` (default 20). On a stop signal the server stops and requests finish before the SDK delivers their usage; it used to shut the SDK down first.
- **Breaking:** `POST /v1/example` trims `message`, refuses one over 280 characters with `422 {"error":"message_too_long"}`, and answers `400 {"error":"invalid_json"}` for a body that is not a JSON object or a `message` that is not a string. `planId` is always a string. A handler failure is answered `500 {"error":"internal_error"}` as JSON.
- A verified request for a path the service does not serve is answered `404 {"error":"not_found"}`, and one with a method the route does not take `405 {"error":"method_not_allowed"}` with an `Allow` header. Both were Express's HTML page. Add `app.use("<path>", onlyMethods("<methods>"))` after each route you declare.
- The two probes are answered by middleware instead of routes, so the startup comparison lists only the routes the business declares; they used to be compared as well. Startup logs the result as `routes_in_sync`.
- **Breaking:** `FS_SECRET_KEY` must start with `fsrt_live_` or `fsrt_test_`. `src/config.ts` now reports a wrong prefix with every other configuration problem; the SDK used to refuse it afterwards.
- `.env.example` lists the same variables, in the same order, as the Go, Python and Rust templates. This version behaves the same as they do.
- A configuration problem stops the service with one plain line for each problem on stderr, the service's name and then a sentence such as `PORT "http" is not a port number`, and exit status 1. It was one JSON log line that held every problem after `ConfigError: invalid configuration:`. An option the SDK refuses is reported the same way, without `FartherShoreError:`. `startupProblems` in `src/config.ts` lists the problems.
- `FS_BACKEND` without `FS_ENVIRONMENT` is reported as `FS_BACKEND is set but FS_ENVIRONMENT is not. Set FS_ENVIRONMENT to production or to the name of a preview environment, or unset FS_BACKEND`, the sentence every template uses. It ended `set both to serve one deployment, or neither`.

## [0.4.2] - 2026-12-18

- Use @farthershore/backend 0.34.0, which reports background usage.

## [0.4.1] - 2026-12-11

- Use @farthershore/backend 0.33.1.

## [0.4.0] - 2026-12-10

- Add `compose.preview.yaml` for isolated loopback preview database testing and `FS_BACKEND` / `FS_ENVIRONMENT` exact-identity configuration in `src/config.ts` and `.env.example`.

## [0.3.0] - 2026-12-08

- Add `template.json` with service rename rules, so `backends scaffold --name <service>` can rename the template on clone.
- Use @farthershore/backend 0.32.0, which verifies platform signatures v2 for requests and webhooks. The template's code is unchanged; it needs the platform release that sends v2.

## [0.2.2] - 2026-12-06

- Update the published starter to use @farthershore/backend 0.31.2.
