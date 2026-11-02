# Anvilonix Backups

Backup, snapshot, and restore tool for Incus VMs/containers and Docker
containers — a small self-hosted Node/Express app (see [server.js](server.js)),
deployed on the K3s cluster by ArgoCD.

## Deploying

Production runs on K3s, synced by ArgoCD from [`k8s/anvilonix-backups`](../k8s/anvilonix-backups).
ArgoCD syncs manifests only; the image is built and pushed by hand to the cluster's registry:

```bash
cd anvilonix-backups
docker build -t 192.168.1.174:5000/anvilonix-backups:vN .
docker push 192.168.1.174:5000/anvilonix-backups:vN
```

Then set the new tag (on both the initContainer and the `app` container) and `APP_VERSION` in
`k8s/anvilonix-backups/deployment.yaml`, commit, and push to `main`. To roll back, revert that
commit — old tags stay in the registry.

### Standalone with Docker Compose

The Compose setup remains for standalone hosts and local testing, but it is not the production
path — don't run it alongside the K3s deployment, or two copies will run scheduled backups. If
used, a [systemd timer](../deploy/docker/README.md) on the host can poll `origin/main` and
rebuild this app whenever this directory changes.

To deploy manually:

```bash
cd anvilonix-backups
git pull
docker compose up -d --build
```

Verify with:

```bash
curl http://localhost:8081/healthz
```

### Rolling back (Compose)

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


### Hold automatic jobs during recovery

Set `ANVILONIX_SCHEDULERS_PAUSED=true` and restart the application to hold both
instance backup and snapshot schedulers, including immediate missed-job catch-up
and automatic policy synchronization. Stored schedule settings are retained.
Manual workflows still use the normal authorization and safety checks. The
read-only status API reports `schedulersPaused`; a healthy API alone does not
mean automatic jobs are enabled. Remove the hold only after validating restored
settings, histories, destinations and host safeguards. This does not control the
separate Kubernetes application-state checkpoint CronJob.

## S3-only destination mode

Dashboard Protection supports explicit Local, Local + target, and S3 only modes.
See [DIRECT-S3.md](DIRECT-S3.md) for endpoint configuration, verification, recovery,
capacity limits and the initial remote-retention hold. Existing schedules retain
their storage behavior. This feature does not lift an existing scheduler pause.
