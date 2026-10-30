# Incus Control Panel

A web-based control panel for managing Incus containers and VMs across multiple Incus servers. Provides a multi-user interface with role-based access control, mTLS authentication with server certificate pinning, and real-time instance management.

## Milestone One — Operational Confidence

Incus Control is becoming an infrastructure operations platform built around one promise: **confidence is the product**. The deterministic Confidence Engine evaluates workload state, recovery readiness, host health, storage capacity, networking, resource pressure, and maintenance visibility. Every score is explainable and every deduction can produce an actionable recommendation.

Read the project constitution in [MANIFESTO.md](MANIFESTO.md) and the architectural decision in [docs/adr/0001-operational-confidence.md](docs/adr/0001-operational-confidence.md).

## Features

- Multi-user authentication with role-based access control (admin, operator, viewer)
- Server registry with certificate pinning for secure mTLS connections
- Instance management: list, start, stop, restart, delete
- Create instances from container images
- Health checks and probes for k8s deployments
- Persistent data storage

## Local Development

### Setup

```bash
npm install
npm run init
npm start
```

This creates an `admin` user and opens the panel at `http://localhost:8080`.

### Testing

```bash
npm test
```

Runs the full test suite (auth, API routes, instance operations, role gating, etc.).

## Prerequisites on each Incus server

```bash
# 1. Expose the HTTPS API
incus config set core.https_address :8443

# 2. Generate a client cert/key for the panel (run wherever you keep credentials)
openssl req -x509 -newkey rsa:4096 -nodes -days 3650 \
  -keyout client.key -out client.crt -subj "/CN=incus-control"

# 3. Trust it on the server
incus config trust add-certificate client.crt

# 4. Get the SERVER's cert fingerprint (paste into the panel's Add-Server form)
incus config trust list           # or:
openssl s_client -connect <host>:8443 </dev/null 2>/dev/null \
  | openssl x509 -noout -fingerprint -sha256
```

## Install with Docker

Needs Docker Engine with the Compose plugin, and a client certificate trusted by
each Incus server (see the prerequisites above).

```bash
docker network create anvilonix-net                    # once per host; shared by the Anvilonix apps
cp .env.example .env                                   # then set SESSION_SECRET and the other secrets
cp config.production.example.json config.production.json
mkdir -p data/tls && cp client.crt client.key data/tls/   # the panel's Incus client credential
docker compose up -d
```

This runs the published image `registry.timsseclab.com/kf4bzt/homelab/incus-control`, at the
version pinned in `docker-compose.yml`. To run another version, set `IMAGE_TAG` in `.env`; to
upgrade, `docker compose pull && docker compose up -d`. It listens on port 8080 (`PUBLISH_PORT`).

Users, servers, alerts, operations history and the `tls/` credential live in `./data`; back
that folder up. `BACKUP_SECRET` encrypts the webhook, GitOps and assistant secrets stored
there, so keep it with the backup: data restored under a different `BACKUP_SECRET` can't
decrypt them. The app refuses to start if `SESSION_SECRET` is unset.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

## Architecture

The control panel communicates with Incus servers via mTLS:
- Client certificate (`client.crt`) and key (`client.key`) are mounted from `data/tls` at `/app/tls`
- Each server entry pins the server's self-signed certificate fingerprint
- Fingerprint mismatches are rejected with an error, preventing MITM attacks

Session management uses a signed cookie store; the `sessionSecret` must be set or the app fails closed (refuses to start / returns 500). Locally it's generated during `npm run init`; in k8s it's injected via the `SESSION_SECRET` env var from the `incus-control-session` Secret (see above), never committed to the repo.

Data storage is in `/app/data` (a PVC in k8s).

## Product direction and roadmap

Incus Control is being developed as a modern Incus control plane combining Portainer-like simplicity, Proxmox-like infrastructure depth, and safe Jarvis-like assistance.

See [PRODUCT_VISION.md](PRODUCT_VISION.md), [ROADMAP.md](ROADMAP.md), [DEVELOPMENT.md](DEVELOPMENT.md), and [CHANGELOG.md](CHANGELOG.md).

## Milestone One: Operational Confidence

Milestone One is complete in v0.2.0-alpha.19. The platform now combines explainable confidence scoring, prioritized recommendations, and a dedicated Operations Center. Infrastructure Confidence is dashboard-only; workload views remain focused on workload health.
