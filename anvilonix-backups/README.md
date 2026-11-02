# Anvilonix Backups

Backup, snapshot, and restore tool for Incus VMs/containers and Docker
containers — a small self-hosted Node/Express app (see [server.js](server.js)).

## Install with Docker

Needs Docker Engine with the Compose plugin.

```bash
docker network create anvilonix-net  # once per host; shared by the Anvilonix apps
cp .env.example .env                 # then set SESSION_SECRET, ANVILONIX_SECRET and both tokens
docker compose up -d
```

This runs the published image `registry.timsseclab.com/kf4bzt/homelab/anvilonix-backups`, at the
version pinned in `docker-compose.yml`. To run another version, set `IMAGE_TAG` in `.env`; to
upgrade, `docker compose pull && docker compose up -d`. It listens on port 8081 (`PUBLISH_PORT`).

Data lives next to the compose file: `./data` (users, sources, schedules, run history; source
credentials are encrypted with `ANVILONIX_SECRET`) and `./storage` (local backup archives, which
grow with retention). Back up `./data` and keep `ANVILONIX_SECRET`: a new one makes every stored
credential undecryptable.

Production runs this compose file on `docker-host`, where a [git poller](../deploy/docker/README.md)
pulls and restarts the app when `docker-compose.yml` changes on `main`.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

Verify with:

```bash
curl http://localhost:8081/healthz
```

### Rolling back (Compose)

Set `IMAGE_TAG` in `.env` to the previous version and run
`docker compose pull && docker compose up -d`. Releases before 0.2.0 were built locally and
are not in the registry.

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
