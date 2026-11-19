# Anvilonix — one install

One Docker Compose project for the whole Anvilonix suite:

| Service | Runs | Published | Purpose |
|---|---|---|---|
| `incus-control` | always | no (see [Ports](#ports)) | The backend: Incus connections, accounts, every Incus action |
| `anvilonix-dashboard` | always | `DASHBOARD_PORT` (8083) | The interface |
| `anvilonix-backups` | profile `backups` | no | Backups and restores |
| `anvilonix-monitoring` | profile `monitoring` | no | Metrics and host checks |
| `anvilonix-deploy` | profile `deploy` | no | Application templates |
| `anvilonix-hosts` | profile `hosts` | no | Host package and Incus updates over SSH |

The image versions are pinned in `compose.yml` as one tested set. CI
(`deploy/ci/check-bundle.mjs`) fails if a pin differs from that app's released version.

> **One host, one layout.** Use this bundle *or* the per-app Compose projects described in
> [deploy/docker](../docker/README.md), never both on the same Docker host. They use the
> same container names and would run two copies of each app.

## Install

Needs Docker Engine with the Compose plugin, `openssl`, and this repository checked out.

```bash
cd deploy/anvilonix
sudo ./init.sh backups hosts      # pick any of: backups monitoring deploy hosts (or: none)
docker compose up -d
```

`init.sh` is safe to run again. It:
- creates `.env` from `.env.example` (mode 0600) and fills every empty secret with a
  random value. It never replaces a secret that is already set.
- records the optional apps in `COMPOSE_PROFILES` and links only those in the Dashboard.
  Run it again with other names to change them, with `none` to turn them all off, or with
  no names to keep the current choice.
- creates `./data/*`, owned by uid 10001, the user the images run as. Run it as root, or
  `chown` the folders yourself.
- creates Incus Control's client certificate (`data/control/tls/`) if it is missing, and
  prints its fingerprint.
- creates the shared `anvilonix-net` Docker network.

Then:
1. **Create the first administrator.** Open the Dashboard on port 8083. Its sign-in page
   offers first-run setup with the one-time token in `data/control/setup-token`. Or set
   `INITIAL_ADMIN_USERNAME` and `INITIAL_ADMIN_PASSWORD` in `.env` before the first start.
2. **Follow Set up Anvilonix.** With no Incus connection yet, the Dashboard's overview
   walks you through trusting Control's certificate on Incus (copyable commands),
   connecting the server with its verified fingerprint, and Connection Doctor.

Set `DASHBOARD_URL` to the address people use. Control's own page links to it. Behind
HTTPS, also set `DASHBOARD_COOKIE_SECURE=true`, and set `DASHBOARD_TRUST_PROXY=true` behind
a trusted reverse proxy.

## Optional apps

- **Backups:** nothing more to set. Control and the Dashboard use its status and trigger
  tokens from `.env`. Archives grow in `data/backups/storage`.
- **Monitoring:** nothing more to set. The Dashboard signs in as `MONITOR_USERNAME` with
  the generated `MONITOR_PASSWORD`.
- **Deploy:** after the first sign-in, create a Control account for Deploy (Administration
  → Users), then set `DEPLOY_CONTROL_USERNAME` and `DEPLOY_CONTROL_PASSWORD`. For the
  Dashboard to list deployments, create a Deploy login and set `DEPLOY_USERNAME` and
  `DEPLOY_PASSWORD`. Then run `docker compose up -d` again.
- **Hosts:** set `HOSTS_SOURCE_ADDRESS` (this machine's address as the Incus hosts see
  it). If this install runs inside an Incus instance of the cluster it updates, also set
  `HOSTS_INSTANCE`. Then follow Host access in the Dashboard.

## Ports

Only the Dashboard is published. To also reach Control (its API and Prometheus
`/metrics`) or the optional apps' own pages from the host, add `compose.ports.yml`:

```bash
docker compose -f compose.yml -f compose.ports.yml up -d
```

It binds them to `127.0.0.1` by default; set `CONTROL_ADDRESS`/`CONTROL_PORT` and so on
in `.env` to change that. Control's own web UI is retired either way.

## Upgrade

```bash
git pull                          # a new, tested set of image versions
cd deploy/anvilonix && ./init.sh   # adds any new secrets; keeps the rest
docker compose pull && docker compose up -d
```

Don't edit the image tags in `compose.yml`. A mixed set is not what CI tested.

## Data and backups

Everything lives under `./data`: Control's accounts, servers and client certificate, the
Dashboard's records, Hosts' SSH key and inventory, Deploy's records, and backup archives.
Back up `./data` and `.env` together. Without `.env`, the stored secrets cannot be
decrypted.

## Tests

`tests/init.test.sh` checks `init.sh` in a scratch copy. CI also runs
`node deploy/ci/check-bundle.mjs` and `docker compose config` with every profile.
