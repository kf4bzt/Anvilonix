# Docker deployment on docker-host

Every app runs as a plain Docker Compose project on a single host
(`docker-host`), using the same `docker-compose.yml` it ships to users, with a
small git-polling script standing in for ArgoCD's auto-sync. This directory is
just the auto-deploy piece that ties them together.

> **Status: becoming production.** Apps are moving here from the K3s cluster one at a time
> (see [the migration plan](../../docs/superpowers/plans/2026-10-30-docker-and-bare-metal-migration.md)).
> Until an app has moved, its K3s copy is the live one.
>
> **Don't run both for the same app.** If an app is served from K3s, stop its Compose copy on
> `docker-host` and make sure the poller below no longer redeploys it — two live copies of
> anvilonix-backups would both run scheduled backups against the same sources.

## Host requirements

- Docker Engine + the Compose plugin (`docker compose version` should work)
- On the same LAN segment as the Incus cluster API (`192.168.1.136:8443`)
  and the Garage S3 endpoint (`192.168.1.222:9000`)
- `git` installed, with this repo cloned (for the GitOps-style auto-deploy
  poller)
- Enough disk for each app's own `data`/`storage` directories —
  `anvilonix-backups/storage` in particular grows with backup retention

## One-time setup

```bash
# The shared network every app's compose file expects:
docker network create anvilonix-net
```

Every app joins `anvilonix-net` as an external network, so apps reach each
other by container name (for example `http://incus-control:8080`,
`http://anvilonix-backups:8080`) no matter which compose project started them.

## Port map

Host ports published on `docker-host`. Each compose file reads `PUBLISH_PORT`
(and, where noted, `PUBLISH_ADDRESS`) from the app's own `.env`, so a user can
move an app without editing the compose file. The defaults below are what
ships.

| App | Container name | Host port | Container port | Default bind |
|---|---|---|---|---|
| incus-control | `incus-control` | 8080 | 8080 | all interfaces |
| anvilonix-backups | `anvilonix-backups` | 8081 | 8080 | all interfaces |
| ansible-incus | `ansible-control-panel` | 8082 | 8080 | all interfaces |
| anvilonix-dashboard | `anvilonix-dashboard` | 8083 | 8083 | all interfaces |
| anvilonix-site | `anvilonix-site` | 8084 | 8080 | `127.0.0.1` (`PUBLISH_ADDRESS`) |
| anvilonix-deploy | `anvilonix-deploy` | 8085 | 8082 | all interfaces |
| dashboard | `dashboard` | 8086 | 80 | all interfaces |
| anvilonix-monitoring | `anvilonix-monitoring` | 8090 | 8090 | `127.0.0.1` (`PUBLISH_ADDRESS`) |
| anvilonix-gateway | `anvilonix-gateway` | 80, 443 | 8080, 8443 | all interfaces (`PUBLISH_ADDRESS`) |
| homepage-bookmarks | `homepage-bookmarks` | 3000 | 3000 | all interfaces |

NGINX Proxy Manager runs on a different host (`192.168.1.17`), so apps that
default to loopback need `PUBLISH_ADDRESS=0.0.0.0` in their `.env` on
`docker-host` to be reachable from it.

## Starting an app

Each app's README has an **Install with Docker** section. In short:

```bash
cd <app-dir>
cp .env.example .env         # and any config.example.json the README mentions
docker compose up -d         # pulls the published image pinned in docker-compose.yml
```

Starting an app once like this is also what opts it in to the poller below.

`incus-control` and `anvilonix-backups` still build from source
(`docker compose up -d --build`) until their migration step switches them to
published images.

## GitOps-style auto-deploy (the ArgoCD equivalent)

`gitops-poll.sh` polls `origin/main`. For each app whose directory changed
**and that is already deployed on this host**, it runs `docker compose pull`
and `docker compose up -d` (or `build` instead of `pull` for an app whose
compose file still has a `build:` section), then removes the image the app
used before. It never starts an app that isn't running here, so it can't
create a second copy of something still served from K3s. If one app fails
(say, an `IMAGE_TAG` that CI hasn't built yet), the rest still deploy, the run
is marked failed in the journal, and the app is retried on every run until it
deploys. The retry list is `.git/gitops-poll-retry`.

Install it:

```bash
cp deploy/docker/homelab-gitops-poll.service deploy/docker/homelab-gitops-poll.timer \
   ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now homelab-gitops-poll.timer
```

(System-wide instead of per-user: drop both files in `/etc/systemd/system/`,
adjust `%h` in the `.service` file to an absolute path, and use `systemctl`
without `--user`.)

On `docker-host` the timer is installed **system-wide** (as root), so check it
with `systemctl list-timers | grep gitops` and
`journalctl -u homelab-gitops-poll` — not the `--user` variants.

Runs every 2 minutes by default (`homelab-gitops-poll.timer`). Unlike
ArgoCD's `selfHeal`, this only reacts to git commits — it won't revert
manual `docker compose` changes made directly on the host outside of git.
