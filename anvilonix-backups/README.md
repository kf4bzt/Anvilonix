# Anvilonix Backups

Backup, snapshot, and restore tool for Incus VMs/containers and Docker
containers — a small self-hosted Node/Express app (see [server.js](server.js)),
deployed as a Docker Compose service on `docker-host`.

## Deploying

Runs via `docker compose` directly from this checked-out directory — no
registry, no image tags to bump. A [systemd timer](../deploy/docker/README.md)
on `docker-host` polls `origin/main` and rebuilds/restarts this app whenever
this directory changes, standing in for ArgoCD's auto-sync from the old
Kubernetes setup.

To deploy manually instead of waiting for the poller:

```bash
cd anvilonix-backups
git pull
docker compose up -d --build
```

Verify with:

```bash
curl http://localhost:8081/healthz
```

### Rolling back

`git revert`/`git reset` to the last-known-good commit on `main`, push, then
either wait for the poller or run `docker compose up -d --build` again.

## Deploying to an Incus container

For a standalone instance running directly on an Incus host (outside the
Docker Compose setup above) — native Node.js + systemd inside a Debian
container, no Docker involved. One-time container setup (Node.js install,
system user, `/etc/anvilonix-backups/config.json` + secrets, the systemd
unit) isn't scripted here; do that once by hand when the container is first
created.

Once the container exists and the service is enabled, redeploy with:

```bash
deploy/incus-redeploy.sh [container-name]   # defaults to "anvilonix-backups"
```

This packages the current working tree, pushes it into the container,
replaces `/opt/anvilonix-backups` (app code only — config in
`/etc/anvilonix-backups` and data in `/var/lib/anvilonix-backups` are
untouched), reinstalls dependencies, restarts the service, and checks
`/healthz`.

## Local development

```bash
npm install
npm run init    # create the first admin user (interactive prompts)
npm start
npm test
```

See [.env.example](.env.example) / [config.example.json](config.example.json) for required
config (`SESSION_SECRET`, `ANVILONIX_SECRET`).
