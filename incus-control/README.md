# Incus Control Panel

A web-based control panel for managing Incus containers and VMs across multiple Incus servers. Provides a multi-user interface with role-based access control, mTLS authentication with server certificate pinning, and real-time instance management.

> **Control's own web UI is retired.** Incus Control now runs as the backend of the
> [Anvilonix Dashboard](../anvilonix-dashboard), which is the interface for everything it
> does. With the default `CONTROL_UI=disabled`, `/` serves a short page pointing at the
> Dashboard (`DASHBOARD_URL`, optional). The API, WebSockets, `/healthz`, `/readyz` and
> `/metrics` are unchanged, and sign-in still uses Control's accounts.
> `CONTROL_UI=enabled` serves the old UI for one more release; after that it is removed.

## Milestone One — Operational Confidence

Incus Control is becoming an infrastructure operations platform built around one promise: **confidence is the product**. The deterministic Confidence Engine evaluates workload state, recovery readiness, host health, storage capacity, networking, resource pressure, and maintenance visibility. Every score is explainable and every deduction can produce an actionable recommendation.

Read the project constitution in [MANIFESTO.md](MANIFESTO.md) and the architectural decision in [docs/adr/0001-operational-confidence.md](docs/adr/0001-operational-confidence.md).

## Features

- [Dependency-aware alert context](docs/TOPOLOGY_ALERT_CONTEXT.md) connects recorded resource signals to topology paths with explicit age, scope and uncertainty
- [Maintenance history and follow-up](docs/MAINTENANCE_FOLLOWUP.md) separate request outcomes, fresh state observations and attributed manual service checks
- [Guided maintenance actions](docs/GUIDED_MAINTENANCE_ACTIONS.md) connect fresh impact reviews to existing stop/restart/evacuation confirmations, with server-side freshness and replay checks
- [Maintenance planning](docs/MAINTENANCE_PLANNING.md) provides read-only impact, readiness and recovery previews with a downloadable checklist
- [Dependency-aware topology](docs/TOPOLOGY_DEPENDENCIES.md) shows resource prerequisites, potential impact, evidence, and declared service dependencies
- [Connection Doctor](docs/CONNECTION_DOCTOR.md) checks the current browser/proxy WebSocket path, Incus access, and optional guest execution with actionable, redacted reports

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

Runs the Node test suite (auth, API routes, instance operations, role gating, etc.).

`npm run test:browser` runs the Connection Doctor, topology and maintenance planning browser regression suites. Install
Chromium with `npx playwright install chromium` first, or set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to a local Chromium binary. Release image
publication requires both suites to pass. See
[Connection Doctor](docs/CONNECTION_DOCTOR.md) for fixture scope and CI details.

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

### First administrator

A new install has no users. Create the first administrator in one of three ways. All of them
work only while the user list is empty, so they can't add or replace an account later.

- **Setup token (default).** On startup with no users, Control logs a one-time token
  (`docker compose logs incus-control | grep setup`) and writes it to `setup-token` in the
  data directory (mode 0600). Open the Anvilonix Dashboard and enter the token, a username
  and a password (12 or more characters) on its first-run screen. The token is deleted
  once the account exists. A restart issues a new token while setup is still pending.
  Wrong tokens are rate limited.
- **Settings.** Set `INITIAL_ADMIN_USERNAME` and `INITIAL_ADMIN_PASSWORD_FILE` (or
  `INITIAL_ADMIN_PASSWORD`) in `.env`. Control then creates the account at startup without a
  token. Invalid values stop startup rather than falling back to the token. Remove them
  after the first start.
- **Command line.** `docker compose exec incus-control node bin/init.js`, or `node bin/init.js`
  from source, prompts for the account.

## Install on bare metal

Runs from systemd as an unprivileged user, with the code read-only in `/opt/incus-control`,
settings in `/etc/incus-control` and data in `/var/lib/incus-control`. Needs Node.js 20 or
newer at `/usr/bin/node` (the distribution package is fine; tested on Debian 13's Node 20), npm, `git` (the GitOps feature clones repositories), `openssl`, and
a client certificate trusted by each Incus server (see the prerequisites above). Run as root,
from the directory holding `client.crt` and `client.key`:

```bash
# 1. Code and dependencies (a release tag; bare metal needs 0.2.0-alpha.38 or later).
git clone --depth 1 --branch incus-control-v0.2.0-alpha.38 \
  https://gitlab.timsseclab.com/kf4bzt/homelab.git /root/homelab-src
cp -a /root/homelab-src/incus-control /opt/incus-control && rm -rf /root/homelab-src
(cd /opt/incus-control && npm ci --omit=dev)
chown -R root:root /opt/incus-control && chmod -R a+rX,go-w /opt/incus-control

# 2. Service user, settings and the Incus client credential.
useradd --system --user-group --no-create-home --home-dir /nonexistent \
  --shell /usr/sbin/nologin incus-control
install -d -m 0750 -o root -g incus-control /etc/incus-control /etc/incus-control/tls
install -m 0640 -o root -g incus-control client.crt client.key /etc/incus-control/tls/
printf '%s\n' '{ "host": "0.0.0.0", "port": 8080, "incus": {' \
  '  "clientCertPath": "/etc/incus-control/tls/client.crt",' \
  '  "clientKeyPath": "/etc/incus-control/tls/client.key" } }' > /etc/incus-control/config.json
chown root:incus-control /etc/incus-control/config.json && chmod 0640 /etc/incus-control/config.json
install -m 0600 /dev/null /etc/incus-control/incus-control.env
printf 'SESSION_SECRET=%s\nBACKUP_SECRET=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" \
  > /etc/incus-control/incus-control.env
# Add any other settings from .env.example's "App settings" (ANVILONIX_*, MONITORING_TOKEN,
# TRUST_PROXY). With anvilonix-backups, also set ANVILONIX_URL to its address.

# 3. Data directory and the first administrator (or skip init.js and use the setup token or
#    INITIAL_ADMIN_* settings described under "First administrator").
install -d -m 0700 -o incus-control -g incus-control /var/lib/incus-control
(umask 077; set -a; . /etc/incus-control/incus-control.env; set +a; cd /opt/incus-control
 CONFIG_PATH=/etc/incus-control/config.json DATA_DIR=/var/lib/incus-control \
   runuser -u incus-control -- node bin/init.js)

# 4. Start it.
install -m 0644 /opt/incus-control/systemd/incus-control.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now incus-control
sleep 3; curl -fsS http://127.0.0.1:8080/healthz
```

The service can write only `/var/lib/incus-control`; logs go to the journal
(`journalctl -u incus-control`).

**Upgrade:** `systemctl stop incus-control`, replace `/opt/incus-control` with the new release
(step 1), then `systemctl start incus-control`. Settings and data live outside the code
directory, so they carry over.

**Back up** `/var/lib/incus-control` and `/etc/incus-control` together. As with Docker, data
restored under a different `BACKUP_SECRET` can't decrypt the stored webhook, GitOps and
assistant secrets.

**Moving from Docker:** stop the container; copy the contents of its `data/` (except `tls/`)
into `/var/lib/incus-control` and `chown -R incus-control:incus-control` them; put
`data/tls/client.{crt,key}` in `/etc/incus-control/tls/` and the `.env` app settings in
`incus-control.env`.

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
