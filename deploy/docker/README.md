# Docker deployment on docker-host

Every app runs as a plain Docker Compose project on a single host
(`docker-host`), using the same `docker-compose.yml` it ships to users, with a
small git-polling script that redeploys an app when its directory changes on `main`. This directory contains the auto-deploy poller and the coordinated manual
release helper that tie them together.

> **Status: production.** Every app moved here from the K3s cluster by 2026-11-02 (see
> [the migration plan](../../docs/superpowers/plans/2026-10-30-docker-and-bare-metal-migration.md));
> K3s is being retired (ArgoCD removed 2026-11-06); the one-off migration scripts were removed
> from the repo and are in git history.
> NGINX Proxy Manager (`192.168.1.17`) forwards each public hostname to this host.
>
> **Don't run two copies of an app.** Two live copies of anvilonix-backups, for example, would
> both run scheduled backups against the same sources.

> **New install?** [deploy/anvilonix](../anvilonix/README.md) runs the whole suite as one
> Compose project, with generated secrets and pinned versions. This page describes the
> per-app layout; don't run both on one host. `deploy/anvilonix/migrate.py` moves a host
> from this layout to the bundle without copying data (see its README).

## Host requirements

- Docker Engine + the Compose plugin (`docker compose version` should work)
- On the same LAN segment as the Incus cluster API and the Garage S3
  endpoint (`192.168.1.222:9000`)
- Python 3 for coordinated rollouts, and `flock` (`util-linux`) for release/poller locking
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
| anvilonix-monitoring | `anvilonix-monitoring` | 8090 | 8090 | `127.0.0.1` (`PUBLISH_ADDRESS`) |
| anvilonix-gateway | `anvilonix-gateway` | 80, 443 | 8080, 8443 | all interfaces (`PUBLISH_ADDRESS`) |
| anvilonix-hosts | `anvilonix-hosts` | not published | 8086 | `anvilonix-net` only |
| homepage-bookmarks | `homepage-bookmarks` | 3000 | 3000 | all interfaces |

incus-control's port serves its API (the Dashboard calls it over `anvilonix-net`),
`/metrics` and a one-line page pointing at the Dashboard: Control has no web UI of its
own. Users only need the Dashboard's port.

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

## GitOps-style auto-deploy

`gitops-poll.sh` polls `origin/main`. For each app whose directory changed
**and that is already deployed on this host and not release-pinned**, it runs `docker compose pull`
and `docker compose up -d` (or `build` instead of `pull` for an app whose
compose file still has a `build:` section), then removes the image the app
used before. It never starts an app that isn't running here. If one app fails
(say, an `IMAGE_TAG` that CI hasn't built yet), the rest still deploy, the run
is marked failed in the journal, and the app is retried on every run until it
deploys. The retry list is `.git/gitops-poll-retry`.

Changes are measured against the last commit the poller evaluated
(`.git/gitops-poll-seen`), not against whatever the checkout held when the run
started, so a manual `git pull` or a run interrupted after its merge cannot hide
an app from later polls. An app whose directory changed but that is on hold or
not deployed here yet also joins the retry list, so lifting the hold (or the
first `docker compose up -d`) deploys the change without waiting for another
commit.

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

It also redeploys the one-install bundle (`deploy/anvilonix`) when that folder changes
and the bundle runs on this host. A file named `.gitops-hold` in an app's folder (or the
bundle's) pauses its automatic deploys.

Runs every 2 minutes by default (`homelab-gitops-poll.timer`). It only
reacts to git commits — it won't revert
manual `docker compose` changes made directly on the host outside of git.

## Coordinated, pinned frontend releases

`rollout.py` replaces repeated per-app shell commands with a plan-first release
flow for the six existing Anvilonix frontend services. It requires Python 3,
Docker Compose v2 and `flock` (normally supplied by `util-linux`). Update this
checkout before using it; lock coordination requires the updated
`gitops-poll.sh`, not an older installed copy. It does not fetch Git, edit `.env`,
start an undeployed app, migrate data, or deploy anything merely by printing a plan.

From the original checkout on docker-host, plan a release using its **full Git
commit**, not a mutable image tag:

```bash
cd /root/git/homelab
python3 deploy/docker/rollout.py --revision FULL_40_CHARACTER_COMMIT
```

Use `--apps` to select a subset, such as a matching Control/Dashboard fix:

```bash
python3 deploy/docker/rollout.py --revision FULL_40_CHARACTER_COMMIT \
  --apps incus-control anvilonix-dashboard
```

After reviewing the plan and finishing active exports, migrations or other
long-running work in those apps, rerun the same command with `--apply`:

```bash
python3 deploy/docker/rollout.py --revision FULL_40_CHARACTER_COMMIT \
  --apps incus-control anvilonix-dashboard --apply
```

The helper uses a consistent backend-first order, with Dashboard last. It:

1. Takes the same `.git/anvilonix-rollout.lock` as the poller. An overlapping run
   stops/skips before touching Git, images or containers.
2. Requires the named containers to be running and healthy. It verifies their
   recorded Compose working directory, project name, service and configuration
   files against this checkout; explicit environment files are preserved.
3. Renders Compose with `IMAGE_TAG=sha-<first-eight-characters>`. It requires the
   selected published image and a healthcheck. Existing bind sources must exist,
   the config JSON bind must be a file, and persistent mount identities/access
   modes, published ports and network memberships must match the running service.
   It does not create missing bind directories or silently select a new named volume.
4. Pulls **every selected image before restarting any app** and verifies each
   image's OCI revision equals the full requested commit. Missing images or an
   eight-character tag collision stop preparation. A passing pipeline does not
   imply every app image was built; select only apps whose image jobs ran.
5. Rechecks the containers and rendered configuration, then recreates one service
   at a time with `--no-deps --no-build --pull never`. It waits for the exact
   verified image/revision to become healthy and checks its persistent mounts,
   ports and networks. The default health timeout is 180 seconds per app; change
   it with `--health-timeout` if needed.
6. Pins each app immediately before its recreation. A failed or uncertain app
   remains pinned to the attempted target; apps not reached remain untouched.
   A failed health/revision check stops the remaining restarts. No automatic
   retry, rollback, image pruning or Compose `down` is performed.

Release pins live in `.git/anvilonix-release-pins`. The updated poller still
fetches/fast-forwards Git and manages unpinned apps normally, but skips automatic
pulls, rebuilds and recreations of pinned apps. This prevents `edge`, a default
package tag or later Compose changes from silently replacing a coordinated
release. A pin applies to that app until another explicit rollout or unpin.

To resume normal `.env`/Compose-default management for selected apps, review and
then apply an unpin (unpin itself does not restart anything):

```bash
python3 deploy/docker/rollout.py --unpin --apps anvilonix-dashboard
python3 deploy/docker/rollout.py --unpin --apps anvilonix-dashboard --apply
```

Each apply writes a private JSON receipt under `.git/anvilonix-rollouts/`, with
previous image references/IDs/revisions, the target and per-app results. Old
images are retained for operator review; a receipt is not a backup or proof that
a rollback is application/data-compatible. Receipts and command errors omit
rendered environment values and credentials. Inspect partial/uncertain results
before deciding how to continue; there is no automatic replay on the next run.

This is a coordinated sequential rollout, not an atomic or zero-downtime
transaction across Compose projects. Only this helper and the updated poller
share the lock; other Docker commands, file editors and external automation can
still race them. Healthchecks do not prove application correctness, quiesce work,
or verify volume contents. Anonymous volumes, dynamic/range ports, nonstandard
network modes and configuration files outside the app directory require manual
review. Git worktrees with a `.git` file are deliberately not supported.

Validation uses simulated Docker/Git calls and real OS lock behavior; it does not
restart production services:

```bash
python3 -m unittest discover -s deploy/docker/tests -v
bash -n deploy/docker/gitops-poll.sh
```
