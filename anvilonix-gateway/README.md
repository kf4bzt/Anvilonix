# Anvilonix Gateway

An HTTPS gateway for Anvilonix apps and other LAN services, managed from
Anvilonix Dashboard (**Gateway**). It is one of the gateway options an
install can choose; NGINX Proxy Manager or any other reverse proxy works too.

Two containers:

- **anvilonix-gateway**: Caddy 2.11.7 with the Cloudflare DNS module, so it can
  get certificates by ACME DNS challenge for hosts that aren't reachable from
  the internet. The dashboard applies routes through Caddy's admin API
  (port 2019, on `anvilonix-net` only); Caddy saves the applied configuration
  and resumes from it after a restart.
- **anvilonix-gateway-access** ([source](../anvilonix-gateway-access)): verifies
  Cloudflare Access tokens for routes with an access profile. It shares the
  gateway's network namespace and listens on `127.0.0.1:8099` only.

The source was recovered on 2026-11-02 from the images that ran in production
(`cloudflare-20261015-r1` and `anvilonix-gateway-access:20261015-r1`).

## Install with Docker

Needs Docker Engine with the Compose plugin, and a Cloudflare API token with
Zone:DNS:Edit for the zone the gateway serves.

```bash
docker network create anvilonix-net   # once per host; shared by the Anvilonix apps
cp .env.example .env                  # then set CLOUDFLARE_API_TOKEN
cp -r config.example config           # trust and access profiles (empty to start)
mkdir -p state && sudo chown 10001:10001 state
docker compose up -d
```

It listens on ports 80 and 443 (`HTTP_PORT`, `HTTPS_PORT`). Then set the
dashboard's `GATEWAY_*` settings (see its `.env.example`) and manage routes
there. Upstreams must be private IPv4 addresses; for apps on the same host, use
the host's address and the app's published port.

Data lives in `./state` (the applied configuration and certificates), owned by
uid 10001. Back it up.

`config/backend-trust/profiles.json` pins certificates of HTTPS backends that
use a private CA (each profile names a PEM file in the same directory).
`config/access/profiles.json` lists routes protected by Cloudflare Access.
The dashboard mounts the same directory, at the same paths, to check them.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.
