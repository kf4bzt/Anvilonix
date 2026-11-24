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

## Install on bare metal

Runs from systemd as an unprivileged user, with the code read-only in
`/opt/anvilonix-backups`, settings in `/etc/anvilonix-backups`, data and local archives in
`/var/lib/anvilonix-backups`, and Docker-source staging files in
`/var/cache/anvilonix-backups`. Needs Node.js 20 or newer at `/usr/bin/node` (the
distribution package is fine), npm, `git` and `openssl`. Run as root:

```bash
# 1. Code and dependencies (a release tag; bare metal needs 0.2.1 or later).
git clone --depth 1 --branch anvilonix-backups-v0.2.1 \
  https://gitlab.timsseclab.com/kf4bzt/homelab.git /root/homelab-src
cp -a /root/homelab-src/anvilonix-backups /opt/anvilonix-backups && rm -rf /root/homelab-src
(cd /opt/anvilonix-backups && npm ci --omit=dev)
chown -R root:root /opt/anvilonix-backups && chmod -R a+rX,go-w /opt/anvilonix-backups

# 2. Service user and settings.
useradd --system --user-group --no-create-home --home-dir /nonexistent \
  --shell /usr/sbin/nologin anvilonix-backups
install -d -m 0750 -o root -g anvilonix-backups /etc/anvilonix-backups
printf '%s\n' '{ "host": "0.0.0.0", "port": 8081 }' > /etc/anvilonix-backups/config.json
chown root:anvilonix-backups /etc/anvilonix-backups/config.json
chmod 0640 /etc/anvilonix-backups/config.json
install -m 0600 /dev/null /etc/anvilonix-backups/anvilonix-backups.env
printf '%s=%s\n' SESSION_SECRET "$(openssl rand -hex 32)" ANVILONIX_SECRET "$(openssl rand -hex 32)" \
  ANVILONIX_STATUS_TOKEN "$(openssl rand -hex 32)" ANVILONIX_TRIGGER_TOKEN "$(openssl rand -hex 32)" \
  > /etc/anvilonix-backups/anvilonix-backups.env
# Optional settings (workspace sign-in, host collectors, the scheduler hold) are in
# .env.example's "App settings" and below; add them to this file the same way.

# 3. Data directories and the first administrator (asks for a username and password).
install -d -m 0700 -o anvilonix-backups -g anvilonix-backups \
  /var/lib/anvilonix-backups /var/lib/anvilonix-backups/storage /var/cache/anvilonix-backups
(umask 077; set -a; . /etc/anvilonix-backups/anvilonix-backups.env; set +a
 cd /opt/anvilonix-backups
 CONFIG_PATH=/etc/anvilonix-backups/config.json USERS_PATH=/var/lib/anvilonix-backups/users.json \
   runuser -u anvilonix-backups -- node bin/init.js)

# 4. Start it.
install -m 0644 /opt/anvilonix-backups/systemd/anvilonix-backups.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now anvilonix-backups
sleep 3; curl -fsS http://127.0.0.1:8081/healthz
```

The service can write only `/var/lib/anvilonix-backups` and `/var/cache/anvilonix-backups`;
logs go to the journal (`journalctl -u anvilonix-backups`).

**Storage.** Local archives go to `/var/lib/anvilonix-backups/storage` and grow with
retention; the app defers a backup when free space drops below 5% or 2 GiB. To use another
disk, mount it at that path (owned by `anvilonix-backups`, mode 0700) before starting the
service. For S3 destinations, add the target in the app (**Protection**); its access keys
are stored encrypted with `ANVILONIX_SECRET` in `backups.json`, never in the env file.

**Sources.** Incus and Docker sources are added in the app; their client certificates are
stored encrypted the same way, so no credential files live on disk.

**Upgrade:** `systemctl stop anvilonix-backups`, replace `/opt/anvilonix-backups` with the
new release (step 1), then `systemctl start anvilonix-backups`. For an Incus container,
`deploy/incus-redeploy.sh [container-name]` does this from a workstation with the current
working tree.

**Back up** `/var/lib/anvilonix-backups` (without `storage/` if the archives are copied
elsewhere) and `/etc/anvilonix-backups` together. Keep `ANVILONIX_SECRET`: a new one makes
every stored credential undecryptable.

**Moving from Docker:** stop the container; copy `data/` into `/var/lib/anvilonix-backups`
and `storage/` into `/var/lib/anvilonix-backups/storage`, then
`chown -R anvilonix-backups:anvilonix-backups /var/lib/anvilonix-backups`; put the `.env` app
settings (with the same `ANVILONIX_SECRET`) in `anvilonix-backups.env`. If incus-control
uses this app, point its `ANVILONIX_URL` at the new address.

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
settings, histories, destinations and host safeguards.

## S3-only destination mode

Dashboard Protection supports explicit Local, Local + target, and S3 only modes.
See [DIRECT-S3.md](DIRECT-S3.md) for endpoint configuration, verification, recovery,
capacity limits and S3 retention. Existing schedules retain
their storage behavior. This feature does not lift an existing scheduler pause.

## Failure notifications

Settings → Notifications sends a message when a scheduled backup or snapshot
(or, for the first two, a manual backup):

- **fails**, or its off-site copy fails;
- **ends needing review** (the outcome couldn't be confirmed);
- **has kept deferring for 2 hours**: a deferral retries every 15 minutes, so a
  blocker that never clears would otherwise go unreported. One message per
  streak; the streak ends at the next run that isn't deferred.

Successful runs send nothing. Messages go to one webhook in one of four formats:
generic JSON, Slack, Discord or [ntfy](https://ntfy.sh). For ntfy, enter the topic
URL (`https://ntfy.sh/my-topic`, or `https://your-server/my-topic` when
self-hosted); with an access token, set the auth header to `Authorization` and
the token to `Bearer tk_…`. The token is stored encrypted and never shown again,
so `ANVILONIX_SECRET` must be set. Use **Send test** to check delivery.

## Backup queue lock

Only one export runs at a time. If an export's outcome is unknown, because it
failed after Incus started exporting or the engine restarted mid-export, the
queue keeps its lock so no other heavy export starts on top of it. The lock
never expires, and **every** backup defers until it is released ("An earlier
export needs operator inspection; queue is blocked").

To release it: on the host the lock names, check that Incus has no export
running (`incus operation list`) and no leftover backup volume. Then an admin
opens Settings → **Backup queue lock**, types the instance name, says what was
checked, and releases it. The release is logged (`backup-lock-released`) and
kept as `lastRelease` in `GET /api/backup-safety`. A lock held by an export
still running in this process can't be released.

When an archive goes over its S3 transfer limit, the engine aborts the S3
upload but keeps reading the rest of the export from Incus, discarding it:
Incus ends a streamed export only once the last byte is taken, and a connection
closed early leaves the export stuck in Incus (`Backing up instance`, progress
frozen) until its daemon restarts. After that, or after the 6-hour deadline,
it asks Incus whether the export has ended, waiting up to 15 minutes. If Incus confirms nothing is running, the run is recorded
as **failed** with the reason, and the queue stays open. Only when Incus can't
confirm it does the lock stay; the run then needs review. Either way the run's
history shows why it stopped (for example "Streaming archive exceeds its
reviewed bound (40 GiB)"); raise the schedule's transfer limit or leave out
snapshots if the instance has grown.

### Backup size against the transfer limit

`GET /api/status` includes `sizeTrends`: for every enabled S3 schedule with a
transfer limit, the latest archive size, its percentage of the limit, growth per
day (a straight line through the successful runs of the last 60 days with the
schedule's current coverage, from 3 runs over 2 days) and the days left until
the limit, plus `overLimitAt` when the newest run was stopped at the limit.
Incus Control raises the **Backup nearing its transfer limit** alert from it, and
the Dashboard shows it on the schedule.

### Activity

`GET /api/status/activity?limit=` (status token) lists, newest first: backup,
volume and database export runs (who or what started them: a person, the
schedule or Incus Control), cancels and interruption reviews, schedule changes,
queue lock releases and recovery imports and reviews. Reasons are the engine's
own wording or what an operator typed; raw remote errors are never included.
The Dashboard's Activity page shows them with Control's audit trail and alerts.

### Deploys wait for running backups

`GET /internal/busy` (loopback only, so reachable through `docker compose exec`)
says whether an export, volume or database export, or recovery import is queued
or running in this engine. The GitOps poller asks it before recreating the
container and waits while it is busy, so a release never cuts off an export.

### Cancelling a stuck run

A run marked **needs review**, or left running/queued by an engine that has
since restarted, never finishes by itself. An operator can cancel it from the
Dashboard: Protection → Recent backup runs → **Cancel run**. Backups first
checks that Incus shows no backup or other operation on the instance and that
no recovery import is running. The operator then types the instance name and
gives a reason. The run is recorded as **cancelled** with who, when and why.

If the queue lock is held for that same instance and no export in this
process holds it, the lock is released in the same write, and the release is
kept with the reason. A lock held for another instance is left alone. Nothing
is deleted or retried, and any archive the run made stays untrusted until
verified. The cancel is logged (`backup-run-cancelled`). A run this engine is
still working on can't be cancelled; it ends on its own deadline.

## Known dependency advisories

As of 0.3.2, `npm audit --omit=dev` reports four advisories, all inside the `minio` S3
client (8.0.7, its newest release), and they are accepted for now:

- `decode-uri-component` (via `query-string` 7) and `stream-json`: denial of service from
  crafted input. Both only process responses from the S3 server you configure, not
  anything a browser or network client sends to Backups.
- The fixed releases are not drop-in: `decode-uri-component` 0.5 is an ES module that
  `query-string` 7 loads with `require`, and the fixed `stream-json` is two major versions
  newer than what `minio` uses. Forcing them could break uploads, so they wait for a
  `minio` release that moves to them.

`body-parser`, `qs` and `fast-xml-parser` are pinned to fixed versions through
`overrides` in `package.json`.

