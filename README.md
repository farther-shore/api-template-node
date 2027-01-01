# FartherShore Node API Template

This is a starter backend for a FartherShore business's own upstream API. It is
deployed outside FartherShore on the Docker host you choose, then registered as
the business backend that the FartherShore gateway forwards subscriber traffic
to.

## Local Dev

```sh
npm install
npm run dev
```

Set `FS_SECRET_KEY` in the environment first. The service does not start
without it, and with it verifies every request as one signed by the
FartherShore gateway. `FS_CORE_URL` is optional and normally unnecessary because
the secret key bootstrap discovers the correct platform URLs.

`FS_SECRET_KEY` is host configuration, not a file: mint it once and set it
as an environment variable on your cloud instance (your host's env-var
settings, `docker run --env`, or your platform's secrets manager). Never
commit it or keep it in a local dotenv file.

## Routes

| Route              | What it answers                                                                                                                                                                                                                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`     | Always `200 {"ok":true}` while the process runs. Open: your host calls it directly. Use it as the liveness check.                                                                                                                                                                                                               |
| `GET /readyz`      | `200 {"ready":true}` once the SDK has loaded its configuration, `503 {"ready":false,"error":"<code>"}` until then and while stopping. Open. Use it as the readiness check.                                                                                                                                                      |
| `POST /v1/example` | Verified, and for a signed-in member only. Answers `{"message","memberId","org","planId"}` and reports one `example_units`. Replace it with your own routes.                                                                                                                                                                    |
| anything else      | Verified first: a request the gateway did not sign is answered `401`. A verified request for a path the service does not serve is answered `404`, and a method the route does not take `405`. The SDK's middleware also answers the platform's webhook deliveries on its own path; the template registers no handlers for them. |

A `/readyz` that is not ready says why with one word, and nothing else: the
probe is open, so the detail stays in the logs.

| `error`        | What it means                                                                                                                                          | What to do                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| `starting`     | The first attempt to load the configuration has not finished.                                                                                          | Wait a few seconds and ask again.                                   |
| `key_rejected` | The platform refused `FS_SECRET_KEY`.                                                                                                                  | Set this business's secret key on the host and restart the service. |
| `unavailable`  | The configuration did not load for another reason: the platform could not be reached, or it has no backend for this key yet. The service keeps trying. | Read the service's log, which has the platform's code and message.  |
| `stopping`     | The service was told to stop and is finishing the requests it has.                                                                                     | Nothing. Ask the replica that replaces it.                          |

`farthershore backends check <business>` reads the word and says what to do.

`POST /v1/example` takes an optional JSON object with an optional string
`message`. The message is trimmed; without one, or with a blank one, the
greeting is `Hello`. Fields it does not know are ignored. What it refuses:

| Status | Body                                           | When                                                                                                        |
| ------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `400`  | `{"error":"invalid_json"}`                     | The body is not JSON, not an object, or `message` is no string.                                             |
| `401`  | `{"error":"<code>"}`                           | The request is not one the gateway signed.                                                                  |
| `403`  | `{"error":"member_subject_required"}`          | The caller is a service account, not a member.                                                              |
| `404`  | `{"error":"not_found"}`                        | The request is verified, and no route serves its path.                                                      |
| `405`  | `{"error":"method_not_allowed"}`               | The request is verified, and the route does not take its method. The `Allow` header names the ones it does. |
| `413`  | `{"error":"body_too_large"}`                   | The body is over the platform's 10 MiB limit.                                                               |
| `422`  | `{"error":"message_too_long","message":"..."}` | The message is over 280 characters.                                                                         |
| `500`  | `{"error":"internal_error"}`                   | The handler failed. The cause is logged, never sent.                                                        |

Usage is reported only for a request that is answered `200`.

A verified request for a path the service does not serve is answered
`404 {"error":"not_found"}`, and one with a method the route does not take
`405 {"error":"method_not_allowed"}` with an `Allow` header. A request body
may be up to 10 MiB, the limit the gateway enforces; a larger one is answered
`413 {"error":"body_too_large"}`. The two probes are not written to the
request log.

When you add a route, add `app.use("<its path>", onlyMethods("<its methods>"))`
after it in `src/app.ts`, as the example route has, so a wrong method is
answered `405` and not `404`.

## Configuration

`src/config.ts` is the only file that reads the environment. It checks every
value at startup, and a problem stops the process before it listens, with
every problem named at once: one line each on stderr, the service's name and
then a sentence such as `PORT "http" is not a port number`, and a non-zero
exit. The SDK reads no variable itself: each of
its options is set in code from these values.

| Variable                   | Default | What it does                                                                                                   |
| -------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| `FS_SECRET_KEY`            | none    | Required. The business's secret key. It must start with `fsrt_live_` or `fsrt_test_`.                          |
| `FS_BACKEND`               | none    | The one backend this deployment serves. Needs `FS_ENVIRONMENT`. Without it the secret key selects the backend. |
| `FS_ENVIRONMENT`           | none    | The one environment this deployment serves: `production`, or a preview's name.                                 |
| `HOST`                     | none    | The one interface to listen on, such as `127.0.0.1` behind a private tunnel. Without it, every interface.      |
| `PORT`                     | `3000`  | The port to listen on. `0` asks for any free port; the port bound is in the `listening` log line.              |
| `LOG_LEVEL`                | `info`  | `debug`, `info`, `warn` or `error`.                                                                            |
| `SHUTDOWN_TIMEOUT_SECONDS` | `20`    | The whole time from a stop signal to the process exiting. Set your host's grace period above it.               |
| `HOSTNAME`                 | none    | Names this replica in the health it reports. Most hosts set it.                                                |
| `DATABASE_URL`             | none    | Read into the config for your own code; the template itself opens no database.                                 |

The optional platform URL override is described under Local Dev above.
`.env.example` lists every variable. The service reads its environment only;
load the file with your shell or your process manager, and keep the real
secret key out of it.

Logs are one JSON object per line on standard error (`time`, `level`, `msg`
and the line's own fields). Each request to a route other than the two probes
is logged with its method, path, status and duration. A secret key or a
request body is never logged.

On `SIGTERM` or `SIGINT` the service stops accepting connections, lets
requests in flight finish, then waits for the usage they reported to be
delivered, all inside `SHUTDOWN_TIMEOUT_SECONDS`. The last two seconds of that
time are kept for usage. It exits `0` when everything finished in time.

## Layout

| File               | What it does                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/config.ts`    | Reads and checks every setting from the environment, in one place.                                                                                                 |
| `src/index.ts`     | Creates the SDK, listens, loads the SDK's configuration in the background, and stops in order on a signal.                                                         |
| `src/app.ts`       | The Express app: the two probes, `fs.middleware()` (which reads and verifies the body), the example route in `fs.handler()`, and the JSON `404` and `405` answers. |
| `src/example.ts`   | The example route's rule, with no HTTP in it. Replace it with your own domain code.                                                                                |
| `src/startup.ts`   | The SDK's options, the retrying load and the ordered shutdown, kept apart from `index.ts` so they are tested.                                                      |
| `src/readiness.ts` | Why `GET /readyz` is not ready: the four words it can say, and what startup and shutdown tell it.                                                                  |
| `src/logs.ts`      | The JSON log.                                                                                                                                                      |

Error answers use the SDK's constants (`ErrorCode.INVALID_JSON`), never a
hand-typed code. `npm run lint` checks formatting and forbids `?:` ternaries.

## Deploy

Build and run this service on any Docker host:

```sh
docker build -t my-business-api .
docker run -p 3000:3000 --env FS_SECRET_KEY my-business-api
```

`--env FS_SECRET_KEY` with no value passes the variable through from your
shell's environment, so the key never appears in the command line or shell
history. On a managed host, set it in the host's secret store instead.

The service listens on `PORT`, defaulting to **3000** — the port the
FartherShore scaffold and transport-mode docs assume — on every interface
unless `HOST` names one. Point your host's liveness check at `GET /healthz` and its
readiness check at `GET /readyz`.

## Secret-key notes

- A business has no secret key until you create one:
  `farthershore backends keys create <business> --for all`. It is shown once and works
  for every backend URL and every environment. Create a dedicated key (add
  `--env <environment>`) only when you need a narrower credential; see the
  secret keys guide.
- Verification is mandatory. Missing, invalid, or mismatched gateway
  signatures always fail closed; there is no option to turn it off. Keep the
  origin URL unadvertised — the gateway is the only intended caller.

## FartherShore Loop

The backend and its routes are declared in `business/`; the URL and the key
are operational. The deploy guide for your host has the full sequence
(`farthershore docs search "deploy a backend"`).

1. Allocate the service's public HTTPS URL on your host, then bind it to the
   backend your `business/` program declares:

   ```sh
   farthershore backends list <business> --format json
   farthershore backends bind <business> <backend> --for all --origin https://<host>
   ```

2. Create a secret key (`farthershore backends keys create <business> --for all`) and
   set it as `FS_SECRET_KEY` in your host's secret store. Pipe it in or paste it into the host's own settings; never
   put it in a command argument, a repository file or a chat.

3. Set `FS_CORE_URL` only when the deployment targets a non-production Farther
   Shore environment (`src/config.ts` reads it and `src/index.ts` passes it to
   the SDK in code), then deploy or restart the service. Startup binds the
   port first, then loads the SDK's configuration in the background and calls
   `fs.ready(app)`, which compares the routes the app serves with the ones
   your business declares, logs the result as `routes_in_sync`, and reports
   the replica ready. A difference is reported to Farther Shore; it never
   stops the service. A
   bootstrap failure (for example 409 `no_backend` before the backend is
   declared and bound, or a platform that cannot be reached) is logged with
   its code and message and does NOT stop the process: it is tried again
   until it succeeds. Meanwhile `/healthz` stays up so the host can tell
   "misconfigured" from "crashed", `/readyz` answers 503 with the cause in
   one word (see [Routes](#routes)), and every verified route still fails
   closed.

4. Confirm the platform sees the backend as healthy:

   ```sh
   farthershore backends list <business> --format json
   farthershore backends check <business>   # names why the deployed backend is not ready: bound, reachable, /readyz, signed event accepted
   ```

Routes must be declared in `business/business.ts` features before subscribers
can reach them through the gateway.
