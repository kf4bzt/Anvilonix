# Anvilonix Site

The standalone, read-only overview site for the **Anvilonix Incus Project**: what
it is, what it does for homelabs, and how it compares to a typical Incus web
dashboard.

This is intentionally **not** part of any application. It has no login, no data
store, and no credentials — it only serves a small static page (markup, styles
and one script, no build step). It was
split out of `anvilonix-deploy` so the suite-wide content is not coupled to a
single product's repo, release cadence, or authenticated session flow.

## Layout

```
public/index.html   the page markup (no build step)
public/site.css     page styles
public/site.js      page behaviour
public/suite-facts.json  hero counts, module tabs, and documented exclusions (CI-checked)
public/anvilonix-palette.css  shared suite palette (synced copy)
server.js           zero-dependency static file server
test/               node:test suite for the server
Dockerfile          node:22-slim image, non-root (UID 10001), read-only friendly
docker-compose.yml  standalone local/loopback trial
```

## Run locally

```bash
npm start          # http://localhost:8080
npm test           # node --test
npm run test:browser  # real Chromium: assets, footer, CSP, axe, screenshots (first run: npx playwright install chromium)
# Refresh screenshots inside CI's pinned Playwright image: text rasterization
# follows that image's fontconfig, so a desktop-rendered baseline won't match CI.
docker run --rm -v "$PWD:/work" -w /work/anvilonix-site mcr.microsoft.com/playwright:v1.64.1-noble \
  sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends fonts-dejavu-core && npm ci --no-audit --no-fund && npx playwright test --update-snapshots' \
  && sudo chown -R "$(id -u):$(id -g)" browser-tests/__screenshots__
```

Override the bind with `PORT` / `HOST` (defaults `8080` / `0.0.0.0`) and the
document root with `PUBLIC_DIR`.

## Install with Docker

Needs Docker Engine with the Compose plugin.

```bash
docker network create anvilonix-net  # once per host; shared by the Anvilonix apps
cp .env.example .env                 # optional; defaults work
docker compose up -d
```

This runs the published image `registry.timsseclab.com/kf4bzt/homelab/anvilonix-site`, at the version pinned in
`docker-compose.yml`. To run another version, set `IMAGE_TAG` in `.env`; to upgrade,
`docker compose pull && docker compose up -d`. It listens on port 8084 (`PUBLISH_PORT`), bound to `127.0.0.1` by default; set
`PUBLISH_ADDRESS=0.0.0.0` when your reverse proxy runs on another host.

It keeps no data.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

## Deploy

In the homelab the site runs on `docker-host` from the compose file above, with
`PUBLISH_ADDRESS=0.0.0.0` so the reverse proxy can reach it on
`192.168.1.223:8084`. To release a new version, bump `version` in `package.json`
and the `IMAGE_TAG` default in `docker-compose.yml`, then push an
`anvilonix-site-v<version>` tag; CI publishes the image and the docker-host
poller redeploys it (see [deploy/docker](../deploy/docker/README.md)).

## Gateway route (LAN / private)

Traffic is published through the Anvilonix Gateway, not directly. Gateway routes
are managed live in the Dashboard (Workspace → Gateway):

- **Hostname:** e.g. `site.timsseclab.com`
- **Backend:** `anvilonix-site` (by container name on `anvilonix-net`) or `192.168.1.223`
- **HTTP port:** `8080` by container name, `8084` by host address
- **Client protocol:** *private HTTPS* (Caddy internal CA), or HTTP for a
  `*.gateway.test` diagnostic route

Review and save the draft, then separately review and apply the route set. This
is the same pattern used by the existing `deploy.timsseclab.com` route. Gateway
routes are not part of the compose file; they are runtime state owned by the
Dashboard.

## Security notes

- No runtime dependencies; nothing is fetched at boot.
- Runs as non-root (UID 10001, set in the `Dockerfile`), with a read-only root
  filesystem, all capabilities dropped and `no-new-privileges` (`docker-compose.yml`).
- The server refuses path traversal, allows only `GET`/`HEAD`, and sets a
  `Content-Security-Policy` with no inline script or style, plus
  `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and
  `Referrer-Policy: no-referrer`.
- The page is public content by design; it is exposed on the LAN/private only,
  not published to the internet.
