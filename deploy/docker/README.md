# Docker-centric deployment: anvilonix-backups + incus-control

Replaces the k8s/ArgoCD setup (`k8s/anvilonix-backups`, `k8s/incus-control`)
with plain Docker Compose on a single host, plus a small git-polling script
standing in for ArgoCD's auto-sync. Both apps already ship their own
`docker-compose.yml` ([anvilonix-backups](../../anvilonix-backups/docker-compose.yml),
[incus-control](../../incus-control/docker-compose.yml)) — this directory is
just the migration tooling and the auto-deploy piece that ties them together.

## What you need to provide

**A Docker host** — a VM or Incus container works fine, doesn't need to be
bare metal. Requirements:

- Docker Engine + the Compose plugin (`docker compose version` should work)
- **On the same LAN segment** as: the Incus cluster API (`192.168.1.136:8443`),
  the Garage S3 endpoint (`192.168.1.222:9000`), and wherever you'll browse
  to it from. No special routing/NAT needed if it's just another box on
  `192.168.1.0/24`.
- Pull access to the private registry (`192.168.1.156:5000`) **only if** you
  choose to have this host pull pre-built images instead of building locally
  (see "Registry vs. local build" below). If it's plain HTTP (no TLS), add it
  to Docker's `insecure-registries` in `/etc/docker/daemon.json` first.
- Disk space: at least ~45GB free for `anvilonix-backups/storage` (currently
  ~13GB real data, but the k8s PVC is provisioned at 40Gi headroom — match
  that or size to your actual retention needs) plus a few hundred MB for
  `incus-control`'s and `anvilonix-backups`' own data directories.
- `git` installed, and this repo cloned on that host (for the GitOps-style
  auto-deploy poller — skip this if you'd rather deploy manually each time).
- A copy of `kubectl` configured against the existing cluster **on whatever
  machine you run `export-from-k8s.sh` from** (doesn't have to be the Docker
  host itself — the export produces a directory you then copy over).

**Decide, before starting:**

- **Reverse proxy for HTTPS?** Today both apps are plain HTTP behind MetalLB
  LoadBalancer IPs — no TLS termination exists yet. incus-control's own
  [DEPLOYMENT.md](../../incus-control/deploy/DEPLOYMENT.md) recommends Caddy/
  Nginx/Traefik in front. Not required to get this working, but worth doing
  if either app will be reachable beyond your own LAN.
- **Registry vs. local build**: the existing `docker-compose.yml` files use
  `build: context: .` — Compose builds the image locally on the Docker host
  from the checked-out source. That's simpler here than the k8s flow (no
  push/pull round-trip needed, since build and run happen on the same
  machine) and is what `gitops-poll.sh` below assumes. If you'd rather keep
  pulling from the registry instead, replace each `build:` block with
  `image: 192.168.1.156:5000/<app>:vN` and drop the `build:` key.

## One-time setup

```bash
# The network both apps' compose files expect to already exist:
docker network create anvilonix-net
```

## Migrating existing data

Run this from a machine with `kubectl` access to the cluster (this sandbox
qualifies, or your own workstation):

```bash
deploy/docker/export-from-k8s.sh
```

This pulls, **read-only against the cluster** (never restarts or scales
anything):

- Both apps' `/app/data` (users, sources, servers, schedules, run history)
- anvilonix-backups' entire `/app/storage` (every backup `.tar.gz` — this is
  the slow part, budget several minutes for ~13GB over the network)
- incus-control's Incus trust cert (`client.crt`/`client.key`) and
  `config.json`
- Both apps' secrets into `.env` files, **reusing the exact existing
  values** — critically, `ANVILONIX_SECRET`, since regenerating it would
  make every already-stored encrypted credential permanently undecryptable

Output lands in `deploy/docker/export/` (gitignored — never committed).
Then, on the Docker host:

```bash
# From wherever export-from-k8s.sh ran, copy its output onto the Docker host:
scp -r deploy/docker/export/anvilonix-backups/. dockerhost:~/git/homelab/anvilonix-backups/
scp -r deploy/docker/export/incus-control/.     dockerhost:~/git/homelab/incus-control/
```

That layers `data/`, `storage/`, `.env`, `config.production.json`, and
`data/tls/` directly into each app's own directory — exactly where their
`docker-compose.yml` files expect them.

**Before starting the containers**, edit `incus-control/.env` and set
`ANVILONIX_PUBLIC_URL` to wherever this host is actually reachable (the
export script leaves a placeholder).

## Starting both apps

```bash
cd anvilonix-backups && docker compose up -d --build
cd ../incus-control  && docker compose up -d --build
```

## Verifying before cutover

Run both **alongside** the still-running k8s deployments first — don't stop
those yet:

```bash
curl http://localhost:8081/healthz   # anvilonix-backups
curl http://localhost:8080/healthz   # incus-control
```

Then log into each UI, confirm the migrated data is there (existing sources,
servers, backup history, schedules), and check `incus-control`'s dashboard
can actually reach the registered Incus server (proves `data/tls/` copied
correctly) and its Backup Server panel shows anvilonix-backups' status
(proves the `anvilonix-net` + status token wiring is right).

## Cutover

**Do this in one sitting, not spread over hours** — both the k8s and Docker
versions run their own 60-second backup-scheduler tick against their own
copy of the data. Leaving both running for long stretches risks two
schedulers making independent, diverging decisions (retention pruning,
backup runs) against what were originally the same records.

```bash
# Scale to zero, don't delete — keeps the PVCs as your rollback point:
kubectl -n anvilonix-backups scale deployment anvilonix-backups --replicas=0
kubectl -n incus-control     scale deployment incus-control     --replicas=0
```

Then point DNS/bookmarks/incus-control's link back to anvilonix-backups at
the new Docker host's address instead of the old MetalLB IPs.

## Rollback

As long as the PVCs weren't deleted, scale the k8s deployments back up:

```bash
kubectl -n anvilonix-backups scale deployment anvilonix-backups --replicas=1
kubectl -n incus-control     scale deployment incus-control     --replicas=1
```

Any writes made against the *Docker* copy after cutover won't be reflected
back in the k8s copy — rollback restores the k8s-side data as of when you
scaled it down, not anything written to Docker since.

## GitOps-style auto-deploy (the ArgoCD equivalent)

`gitops-poll.sh` polls `origin/main`, and if either app's directory changed,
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

Runs every 2 minutes by default (`homelab-gitops-poll.timer`). Unlike
ArgoCD's `selfHeal`, this only reacts to git commits — it won't revert
manual `docker compose` changes made directly on the host outside of git.
