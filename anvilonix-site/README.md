# Anvilonix Site

The standalone, read-only overview site for the **Anvilonix Incus Project**: what
it is, what it does for homelabs, and how it compares to a typical Incus web
dashboard.

This is intentionally **not** part of any application. It has no login, no data
store, and no credentials — it only serves one self-contained HTML page. It was
split out of `anvilonix-deploy` so the suite-wide content is not coupled to a
single product's repo, release cadence, or authenticated session flow.

## Layout

```
public/index.html   the whole page (single file, no build step)
server.js           zero-dependency static file server
test/               node:test suite for the server
Dockerfile          node:22-slim image, non-root (UID 10001), read-only friendly
docker-compose.yml  standalone local/loopback trial
```

## Run locally

```bash
npm start          # http://localhost:8080
npm test           # node --test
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

The site is deployed like the rest of the suite. Manifests live in the monorepo
GitOps path `k8s/anvilonix-site` and are reconciled by the ArgoCD Application
`anvilonix-site`.

1. Build and push the image to the homelab registry:

   ```bash
   docker build -t 192.168.1.174:5000/anvilonix-site:0.1.0 .
   docker push 192.168.1.174:5000/anvilonix-site:0.1.0
   ```

2. Set the image tag in `k8s/anvilonix-site/deployment.yaml`, then commit and let
   ArgoCD sync (or `kubectl apply -k k8s/anvilonix-site` for a one-off trial).

3. The `anvilonix-site` Service is a `LoadBalancer` on the LAN pool
   (`192.168.1.170–185`). Note its assigned IP:

   ```bash
   kubectl -n anvilonix-site get service anvilonix-site
   ```

## Gateway route (LAN / private)

Traffic is published through the Anvilonix Gateway, not directly. Gateway routes
are managed live in the Dashboard (Workspace → Gateway):

- **Hostname:** e.g. `site.timsseclab.com`
- **Backend:** the site's LoadBalancer IPv4 (from the step above)
- **HTTP port:** `8080`
- **Client protocol:** *private HTTPS* (Caddy internal CA), or HTTP for a
  `*.gateway.test` diagnostic route

Review and save the draft, then separately review and apply the route set. This
is the same pattern used by the existing `deploy.timsseclab.com` route. Gateway
routes are not part of the k8s manifests; they are runtime state owned by the
Dashboard.

## Security notes

- No runtime dependencies; nothing is fetched at boot.
- Runs as non-root with a read-only root filesystem and all capabilities dropped
  (`k8s/anvilonix-site/deployment.yaml`).
- The server refuses path traversal, allows only `GET`/`HEAD`, and sets
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- The page is public content by design; it is exposed on the LAN/private only,
  not published to the internet.
