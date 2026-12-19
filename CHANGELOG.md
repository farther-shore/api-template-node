# Changelog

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
