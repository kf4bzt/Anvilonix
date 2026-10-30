# Docker-centric deployment: anvilonix-backups + incus-control

Both apps run as plain Docker Compose services on a single host
(`docker-host`), with a small git-polling script standing in for ArgoCD's
auto-sync. Both apps ship their own `docker-compose.yml`
([anvilonix-backups](../../anvilonix-backups/docker-compose.yml),
[incus-control](../../incus-control/docker-compose.yml)) — this directory is
just the auto-deploy piece that ties them together. `homepage-bookmarks` and
`ansible-incus` followed the same pattern later and also run here.

> **Status: fallback path, not production.** Production runs on the K3s cluster, deployed by
> ArgoCD from [`k8s/`](../../k8s) (see
> [the K3s runbook](../../docs/superpowers/plans/2026-09-29-k3s-cluster-rebuild-runbook.md)).
> The Talos/Omni cluster that preceded it was decommissioned on 2026-09-21; this Compose setup
> bridged the gap, and the K3s rebuild followed. Use this directory for a standalone host or as
> a stopgap.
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
| anvilonix-deploy | — | 8085 (reserved) | — | — |
| dashboard | `dashboard` | 8086 | 80 | all interfaces |
| anvilonix-monitoring | `anvilonix-monitoring` | 8090 | 8090 | `127.0.0.1` (`PUBLISH_ADDRESS`) |
| homepage-bookmarks | `homepage-bookmarks` | 3000 | 3000 | all interfaces |

NGINX Proxy Manager runs on a different host (`192.168.1.17`), so apps that
default to loopback need `PUBLISH_ADDRESS=0.0.0.0` in their `.env` on
`docker-host` to be reachable from it.

## Starting an app

```bash
cd <app-dir> && docker compose up -d --build
```

## GitOps-style auto-deploy (the ArgoCD equivalent)

`gitops-poll.sh` polls `origin/main`, and if any app's directory changed,
rebuilds and restarts just that app:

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
