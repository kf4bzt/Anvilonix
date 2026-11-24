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

## Moving an existing install

A host that runs each app as its own Compose project (the layout in
[deploy/docker](../docker/README.md)) moves to the bundle with `migrate.py`, without
copying data. Run it as root in this folder of the host's checkout:

```bash
sudo ./migrate.py plan       # reads the running apps; writes files here; changes nothing else
sudo ./migrate.py apply      # pulls, stops the per-app containers, starts the bundle
sudo ./migrate.py rollback   # back to the per-app projects, any time
sudo ./migrate.py status
```

`plan` reads each running app with `docker inspect` and writes:
- **`.env`:** the bundle's settings, taken from the apps' current values. Secrets are kept
  exactly, because some encrypt stored data. Values two apps share (the Backups status
  token, the Hosts token, Monitoring's credentials) must already agree, or the plan stops.
- **`compose.override.yml`:** keeps each app on its existing data folders and Docker
  volumes (the Dashboard's `workspace-data`, the Gateway's config folders), on the same
  published ports, and on any fixed value that differs from the bundle's.
- **`migrated/<app>.env`:** every other setting each app has today (sign-in sharing,
  Gateway, site URL, ...).
- **`.migration.json`:** how to start the per-app projects again on rollback.

It prints setting names, never values, and writes these files with mode 0600. Running
apps decide the profiles: an app that is not running stays off.

`apply` refuses if the running containers changed since `plan`. It pulls the bundle's
images while the apps keep running, then stops and removes the per-app containers (their
data is untouched) and starts the bundle. If the bundle is not healthy within four
minutes, it starts the per-app projects again on its own. Downtime is about a minute.
`apply` and `rollback` hold the same lock as the GitOps poller.

**After the move:**
- The GitOps poller (`deploy/docker/gitops-poll.sh`) redeploys the bundle when
  `deploy/anvilonix/` changes on `main`. A release commit bumps the pins here, so releases
  deploy on their own once CI has pushed the images. Per-app `IMAGE_TAG` pins no longer
  apply. To pause automatic deploys, create `deploy/anvilonix/.gitops-hold`.
- While Backups 0.4.3 or later is exporting or importing, the poller updates the rest of
  the bundle and leaves Backups for later; it is redeployed on the first run after the
  work finishes (checked every 2 minutes). A wait over 6 hours
  (`GITOPS_BACKUP_WAIT_SECONDS`) is reported as a failed run, but Backups is still not
  restarted mid-export.
- The per-app folders keep their data, `.env` and config; the bundle uses them in place.
  Don't start a per-app project again: Docker refuses, because the bundle uses the same
  container names.
- Apps the bundle does not include (the Gateway, the site, homepage bookmarks,
  ansible-incus) stay per-app projects.

The move was rehearsed end to end against the released images: plan, apply, a forced
start failure that rolled back on its own, and rollback.

## Optional apps

- **Backups:** nothing more to set. Control and the Dashboard use its status and trigger
  tokens from `.env`. Archives grow in `data/backups/storage`.
- **Monitoring:** nothing more to set. The Dashboard signs in as `MONITOR_USERNAME` with
  the generated `MONITOR_PASSWORD`. Its 30-day measurement history is in the
  `monitoring-data` Docker volume (`docker volume rm anvilonix_monitoring-data` clears it).
- **Deploy:** after the first sign-in, create a Control account for Deploy (Administration
  → Users), then set `DEPLOY_CONTROL_USERNAME` and `DEPLOY_CONTROL_PASSWORD`. For the
  Dashboard to list deployments, create a Deploy login and set `DEPLOY_USERNAME` and
  `DEPLOY_PASSWORD`. Then run `docker compose up -d` again.
- **Certificate expiry:** Monitoring checks the certificate of every HTTPS service check.
  For other hosts (gateway routes, a NAS), add `CERTIFICATE_CHECKS_JSON=["git.example.com",
  "nas.example.com:8443"]` to `migrated/anvilonix-monitoring.env` (after a migration) or to
  the service's `environment` in `compose.override.yml`, then `docker compose up -d`. They
  show on the Monitoring page; the **Certificate expiring** alert rule sets the warning days
  ([details](../../anvilonix-monitoring/README.md#certificate-expiry)).
- **Status page:** with service checks in Monitoring, create a shareable read-only link under
  Administration → Status page ([guide](../../anvilonix-dashboard/docs/status-page.md)).
- **Weekly report:** Administration → Weekly report, using the scheduled-updates token
  ([guide](../../anvilonix-dashboard/docs/weekly-report.md)).
- **Scheduled updates:** Host access → Scheduled updates, with an operator API token
  ([guide](../../anvilonix-dashboard/docs/scheduled-updates.md)).
- **API tokens:** give Deploy (`DEPLOY_CONTROL_TOKEN`, operator) and the wall display
  (`DISPLAY_TOKEN`, viewer) tokens from Administration → API tokens instead of accounts
  ([guide](../../anvilonix-dashboard/docs/api-tokens.md)). Maintenance windows:
  [guide](../../anvilonix-dashboard/docs/maintenance-windows.md).
- **Two-factor sign-in:** nothing to set (it uses `CONTROL_BACKUP_SECRET`, which `init.sh`
  generates; keep it unchanged). Leave it off for the display and Deploy service accounts
  ([guide](../../anvilonix-dashboard/docs/two-factor.md)).
- **Wall displays:** create a Control **viewer** account, set `DISPLAY_USERNAME` and
  `DISPLAY_PASSWORD`, then create links under Administration → Wall displays
  ([guide](../../anvilonix-dashboard/docs/wall-displays.md)).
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

### Settings backup

`settings-backup.py` saves everything needed to rebuild this install in one encrypted
file: each app's data (accounts, two-factor, API tokens, alert rules and destinations,
maintenance windows, servers and client certificate, templates, display and status links,
Deploy's connection, Hosts' SSH key, Monitoring's history) plus `.env`,
`compose.override.yml` and `migrated/`. It follows `docker compose config`, so it finds data
in migrated folders and Docker volumes too. Instance backup archives (`data/backups/storage`)
are not included: they are your instances' backups and can be large.

```bash
sudo ANVILONIX_BACKUP_PASSPHRASE='…' ./settings-backup.py create --keep 14   # into settings-backups/
sudo ./settings-backup.py inspect settings-backups/anvilonix-settings-….tar.enc
sudo ./settings-backup.py restore FILE --stop --start
```

- The passphrase (12+ characters) is asked for, or read from `ANVILONIX_BACKUP_PASSPHRASE`.
  Keep it outside the backup, for example in a password manager: without it the file
  cannot be read. Encryption is AES-256 with a PBKDF2-derived key (`openssl enc`, 600,000
  iterations).
- `create` writes `settings-backups/anvilonix-settings-<time>.tar.enc` (mode 0600, ignored
  by git); `--out DIR` writes elsewhere, `--keep N` keeps the newest N. Copy it off the host.
- `restore` needs the apps stopped (`--stop` stops them), first saves the current state as
  `pre-restore-<time>.tar.enc`, then replaces each app's data and the settings files, keeping
  file owners. `--start` starts the apps afterwards. On a new host, run `./init.sh` with the
  same profiles first, then restore: the backup's `.env` brings back the original secrets.
- Run it as root from this folder. It holds the same lock as the GitOps poller while it restores.

To make one every night (keeping two weeks), add a root cron entry:

```
15 3 * * * cd /root/git/homelab/deploy/anvilonix && ANVILONIX_BACKUP_PASSPHRASE="$(cat /root/.anvilonix-backup-pass)" ./settings-backup.py create --keep 14 >/var/log/anvilonix-settings-backup.log 2>&1
```

with the passphrase in `/root/.anvilonix-backup-pass` (`chmod 600`).

## Tests

`tests/init.test.sh` checks `init.sh` in a scratch copy. CI also runs
`node deploy/ci/check-bundle.mjs` and `docker compose config` with every profile.
