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

Set `FS_SECRET_KEY` in the environment before running against a real
FartherShore gateway. `FS_CORE_URL` is optional and normally unnecessary because
the secret key bootstrap discovers the correct platform URLs.

`FS_SECRET_KEY` is host configuration, not a file: mint it once and set it
as an environment variable on your cloud instance (your host's env-var
settings, `docker run --env`, or your platform's secrets manager). Never
commit it or keep it in a local dotenv file.

The template exposes open liveness at `GET /healthz` and an example protected
route at `POST /v1/example`.

## Layout

| File             | What it does                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `src/config.ts`  | Reads every setting from the environment, in one place.                                            |
| `src/index.ts`   | Passes the SDK its options in code, listens, then calls `fs.ready(app)`.                           |
| `src/app.ts`     | The Express app: raw-body capture, `fs.middleware()`, and the example route behind `fs.handler()`. |
| `src/startup.ts` | The startup log lines, kept separate so they are tested.                                           |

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
FartherShore scaffold and transport-mode docs assume. Set `PORT` to override it.

## Secret-key notes

- The business's default secret key works for every backend URL and every
  environment. It is shown once, when the business is created. Use a dedicated
  key (`farthershore backends keys create`) only when you need a narrower
  credential; see the secret keys guide.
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

2. Set the business's default secret key as `FS_SECRET_KEY` in your host's
   secret store. Pipe it in or paste it into the host's own settings; never
   put it in a command argument, a repository file or a chat.

3. Set `FS_CORE_URL` only when the deployment targets a non-production Farther
   Shore environment (`src/config.ts` reads it and `src/index.ts` passes it to
   the SDK in code), then deploy or restart the service. Startup binds the
   port first, then calls `fs.ready(app)`, which bootstraps the backend,
   reconciles routes, and reports the replica ready. A bootstrap failure (for
   example 409 `no_backend` before the backend is declared and bound) is
   logged with its code and message and does NOT stop the process: `/healthz`
   stays up so the host can tell "misconfigured" from "crashed", while every
   verified route still fails closed.

4. Confirm the platform sees the backend as healthy:

   ```sh
   farthershore backends list <business> --format json
   ```

Routes must be declared in `business/business.ts` features before subscribers
can reach them through the gateway.
