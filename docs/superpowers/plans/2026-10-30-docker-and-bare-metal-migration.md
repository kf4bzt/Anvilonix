# Move off K3s: Docker Compose and bare metal — plan, 2026-10-30

Goal: run every app the way users will run it. Users will install with **Docker Compose** or on **bare metal** (Node + systemd); there will be no Helm chart and no Kubernetes support. Production moves from K3s + ArgoCD to the existing `docker-host`, deployed from git, and each app gains a documented bare-metal install. When nothing is left on K3s, the cluster and its manifests are retired.

## Ground rules

- **One copy per app.** Before an app starts on `docker-host`, scale its K3s Deployment to 0 and remove it from ArgoCD sync. Two copies of anvilonix-backups would both run scheduled backups; two copies of incus-control would both write `data/`.
- **The compose file we run is the compose file we ship.** No homelab-only overrides in the committed `docker-compose.yml`; site-specific values live in an ignored `.env` and config files derived from the committed `*.example` files.
- **Data moves before traffic moves.** Copy each Longhorn PVC to the app's Docker volume, start the container, verify, then repoint NPM. Keep the PVC until the app has run cleanly on Docker for a week.
- **No secrets in git.** Secrets come out of Kubernetes Secrets into each app's ignored `.env` or config file.
- Conventional Commits, one app per commit series, so a single app can be rolled back on its own.

## Current state

| App | K3s today | Compose file today | Data to migrate |
|---|---|---|---|
| incus-control | ArgoCD, tag `gateway-20261028-r14` | `build:` + `image: incus-control:v183`, port 8080 | `incus-control-data` (1Gi), mTLS material in Secret `incus-control-tls` |
| anvilonix-backups | ArgoCD, `anvilonix-backups:v2` | `build:` + `image: anvilonix-backups:v19`, port 8081 | `anvilonix-backups-state` (1Gi), `anvilonix-backups-storage` (100Gi) |
| anvilonix-dashboard | ArgoCD, `v2` | `build: .`, port 8083, `.env` | `anvilonix-workspace-data` (1Gi: deployments, operations, gateway JSON) |
| anvilonix-monitoring | ArgoCD, `v1` | `build: .`, `127.0.0.1:8090`, `.env` | none |
| anvilonix-site | manifests in `k8s/`, `0.1.0` | `build: .`, `127.0.0.1:8084` | none |
| anvilonix-deploy | ArgoCD, `0.1.0` | **no source in repo** | `anvilonix-deploy-data` (1Gi) |
| anvilonix-gateway | Caddy (Cloudflare DNS) + access sidecar | none | `gateway-state` (2Gi) |
| dashboard | ArgoCD, `v1` | `build:`, port **8080** (clashes with incus-control) | none |
| homepage-bookmarks | manifests in `k8s/`, `v1` | `build:`, port 3000 | `homepage-bookmarks-data` (1Gi) |
| ansible-incus | not on K3s | `build:`, port 8082 | already on `docker-host` |
| registry | `registry:2` at `192.168.1.174:5000` | n/a | `registry-storage` (20Gi) — replaced, not migrated |

Other findings:
- `.gitlab-ci.yml` builds only incus-control, pushes to the K3s-hosted registry, and deploys with `kubectl`.
- `deploy/docker/gitops-poll.sh` already redeploys incus-control and anvilonix-backups on `docker-host` by rebuilding from source.
- `deploy/docker/gitops-poll.sh` mentions `export-from-k8s.sh`, which is not in the repo.
- Compose files use two different networks: `anvilonix-net` and `homelab`.

## Phase 0 — Decisions and prep

- [x] **Locate anvilonix-deploy's source.** It was a gitlink to commit `7d6d367` of a repository that can't be found; recovered from the last production image instead (2026-11-02, see Progress).
- [x] **Gateway decision.** Keep anvilonix-gateway (Caddy + access sidecar) as one of the gateway options an install can choose; NGINX Proxy Manager or another reverse proxy works too. In this lab NPM (`192.168.1.17`) stays the front door. Compose file written and `gateway-state` moved (2026-11-02, see Progress).
- [x] **Port map** for `docker-host`, fixing the 8080 clash (move `dashboard` to another port). Done: `dashboard` → 8086, 8085 reserved for anvilonix-deploy, ports overridable with `PUBLISH_PORT`; see `deploy/docker/README.md#port-map`.
- [x] **One shared network.** Settle on `anvilonix-net` for all apps; `homelab` goes away. Done for all compose files except incus-control and anvilonix-backups, which already used it.
- [ ] Recreate the missing `export-from-k8s.sh` (or replace it with the copy steps in Phase 3) to pull Secrets into `.env` files.
- [ ] Confirm `docker-host` disk can hold `anvilonix-backups/storage` (100Gi today, grows with retention).

## Phase 1 — CI and registry

Move images to GitLab's built-in container registry, so the images we deploy are the images users pull.

- [ ] Enable the container registry on `gitlab.timsseclab.com` (served through NPM; needs its own hostname or path and HTTPS).
- [ ] Rewrite `.gitlab-ci.yml`:
  - `test` stage: existing ansible-watcher pytest, plus each Node app's tests where they exist (`anvilonix-site/test`, etc.).
  - `build` stage: one job per app, `rules: changes: [<app>/**]`, pushing `$CI_REGISTRY_IMAGE/<app>:<version>` and `:latest`. Version comes from each app's `package.json`; also push `:sha-$CI_COMMIT_SHORT_SHA`.
  - Remove the `kubectl` `deploy` stage.
- [ ] Tag releases `<app>-v<version>`; a tag push builds that version.

## Phase 2 — Make each compose file the user install

Done for anvilonix-site, dashboard, homepage-bookmarks, anvilonix-monitoring, anvilonix-dashboard and ansible-incus. **incus-control and anvilonix-backups are deferred to their Phase 3 step**: they are live on `docker-host`, so changing their compose files makes the poller redeploy them, and that switch from local builds to published images should happen as part of their migration.

For every app:

- [x] `image: ${IMAGE_REGISTRY:-registry.timsseclab.com/kf4bzt/homelab}/<app>:${IMAGE_TAG:-<pinned version>}`; `build: .` moved to `docker-compose.build.yml` for development. (Six apps.)
- [x] `.env.example` with a Docker Compose section (`IMAGE_TAG`, `IMAGE_REGISTRY`, `PUBLISH_PORT`, `PUBLISH_ADDRESS` where relevant) ahead of each app's own settings. (Six apps.)
- [x] Data location documented in each README (`./data` binds or the `workspace-data` volume). (Six apps.)
- [x] Healthcheck, `restart: unless-stopped`, `anvilonix-net`. (Already true, or fixed in the port-map change.)
- [x] README "Install with Docker" section: copy example files, `docker compose up -d`, choosing a version, upgrading, data, building from source. (Six apps.)
- [ ] Remove "Production runs on K3s" wording — per app, as each one migrates in Phase 3 (until then K3s really is where it runs).
- [x] `.env` ignored repo-wide.
- [x] CI refuses a release tag unless the app's `docker-compose.yml` pins `IMAGE_TAG` to that version.
- [x] Push the first release tags so the pinned versions exist in the registry (2026-10-30; GitLab only creates pipelines for the first four tags in one push, so push at most four at a time): `anvilonix-site-v0.1.0`, `dashboard-v1.0.0`, `homepage-bookmarks-v1.0.0`, `anvilonix-monitoring-v0.1.0`, `anvilonix-dashboard-v0.13.0`, `ansible-incus-v0.1.0`.

Poller (`deploy/docker/gitops-poll.sh`):

- [x] Covers all apps (list at the top of the script).
- [x] Deploys by `docker compose pull && up -d`, or `build && up -d` for a compose file that still has `build:`.
- [x] Only touches apps already deployed on the host (never starts a second copy); one app failing doesn't stop the others, and the run exits non-zero.
- [x] Removes the previous image after a redeploy.

Release process: bump `version` in the app's `package.json` (if it has one) and the `IMAGE_TAG` default in its `docker-compose.yml`, commit, then push the tag `<app>-v<version>`.

## Phase 3 — Migrate apps one at a time

Order, lowest risk first:

1. anvilonix-site (no data)
2. dashboard (no data; new port)
3. homepage-bookmarks (1Gi)
4. anvilonix-monitoring (no data; depends on incus-control's API, which stays reachable)
5. anvilonix-dashboard (depends on the others' URLs; update them as each moves)
6. incus-control (data + mTLS; every other Anvilonix app depends on it)
7. anvilonix-deploy (after Phase 0 source decision)
8. anvilonix-backups (100Gi; move last, during a window with no scheduled backup)
9. anvilonix-gateway (kept)

Per app:

- [ ] Write `.env` / config on `docker-host` from the Kubernetes Secret and ConfigMap.
- [ ] Scale the K3s Deployment to 0 and disable its ArgoCD auto-sync (otherwise ArgoCD scales it back up).
- [ ] Copy the PVC contents to the Docker data directory (`kubectl cp`, or a one-off pod with `tar` piped through `kubectl exec`). Check file counts and sizes match.
- [ ] `docker compose up -d`; healthcheck goes healthy.
- [ ] Repoint the app's NPM proxy host to `docker-host:<port>`; update any app that calls it by URL.
- [ ] Browser check of the main pages; for backups, run one manual backup and one test restore.
- [ ] Remove the app from `argocd/applications.yaml`.

Rollback for any app: stop the compose stack, scale the K3s Deployment back to 1, revert the NPM proxy host. The PVC is untouched until Phase 5.

### Progress

- **anvilonix-backups** (2026-10-30, completed 2026-11-02): was running on both K3s and docker-host. On 10-30 the K3s copy was scaled to 0 (ArgoCD auto-sync off) and docker-host's `v19` kept, but that was the wrong copy: K3s ran `hardening-20261022-r1`, built from code never committed (workspace sign-in, the dashboard's workspace routes, direct/volume S3, backup safety, host collectors), against newer state (`anvilonix-backups-state-recovered-20261019`). docker-host's state dated from 09-21 and its source still pointed at incus-lab01 (`192.168.1.136`, dead since 10-05), so no backup succeeded from 10-30 until the source was repointed to `.214` on 11-02. Fixed on 11-02: the K3s code recovered into the repo (4bd3a8c; this also corrects 7e27c9d, which wrongly said production never ran the `wip/unwired-features` modules), released as published image `0.2.0`, and `deploy/docker/migrate-anvilonix-backups-from-k3s.sh` moved K3s's state and its 15 archives (58 GB) to docker-host, run there with temporary scoped K3s access (`deploy/docker/k3s-migration-access.yaml`). docker-host's own archives stay in `./storage` (a symlink to `/mnt/anvilonix-storage`); its old state is in `data.pre-k3s-20261102-193907`. Manual backup and a restore as new verified. Schedulers paused (`ANVILONIX_SCHEDULERS_PAUSED`, as on K3s) until checked. The K3s Service (`192.168.1.176`) has no selector and an EndpointSlice `anvilonix-backups-docker-host` → `192.168.1.223:8081`. NPM `incus-backups.timsseclab.com` → `192.168.1.223:8081`.
- **anvilonix-dashboard** (2026-11-02): production ran the repo's code (`0.13.0`). Moved with `deploy/docker/export-anvilonix-dashboard-from-k3s.sh` → `import-anvilonix-dashboard.sh`, including the `anvilonix-workspace-data` volume. K3s deployment scaled to 0, ArgoCD auto-sync off; its Service (`192.168.1.180:8083`, also the `dashboard.timsseclab.com` ingress) has no selector and an EndpointSlice `anvilonix-dashboard-docker-host` → `192.168.1.223:8083`. Gateway management was unavailable on docker-host until the gateway moved (restored 2026-11-02); Longhorn/state-backup status stays unavailable (it needs the cluster); `gateway.json` moved with the data. Moving it also fixed its Backups panel, broken since 10-30 (it called backups by cluster DNS). Restore in place (Protection) fails: it needs incus-control's rename route, which only exists on `wip/unwired-features` and never ran in production.
- **incus-control** (2026-10-30): production was the K3s copy (`gateway-20261029-r26`), which carried uncommitted changes; recovered into the repo (5d529fc) and released as `0.2.0-alpha.33`. Data and secrets moved with `deploy/docker/export-incus-control-from-k3s.sh` / `import-incus-control.sh` (the export needs `kubectl exec`, which the Rancher proxy breaks; use a direct K3s kubeconfig). docker-host now runs it; K3s deployment scaled to 0, ArgoCD auto-sync off. The K3s Service `incus-control/incus-control` has no selector and a hand-made EndpointSlice (`incus-control-docker-host` → `192.168.1.223:8080`), so `192.168.1.177:8080` and in-cluster clients still work. Remove both when the last in-cluster client (anvilonix-monitoring, anvilonix-dashboard) has moved and nobody uses `.177`. Rollback: delete the EndpointSlice, restore the selector `app: incus-control`, scale to 1.
- **anvilonix-site** (2026-10-30): was not on K3s at all (manifests only). Started on docker-host from `0.1.0` with `PUBLISH_ADDRESS=0.0.0.0`; serves on `192.168.1.223:8084`. No hostname yet.
- **homepage-bookmarks** (2026-10-30): ran on both; the docker-host copy holds the real bookmarks. K3s copy scaled to 0, ArgoCD auto-sync off, volume kept. Its Service (`192.168.1.175:3000`) has no selector and an EndpointSlice `homepage-bookmarks-docker-host` → `192.168.1.223:3000`. docker-host switched from a local build to the published `1.0.0` (data kept; a copy is in `data.pre-1.0.0-20261030`).
- **anvilonix-monitoring** (2026-10-31): the live K3s pod read workspace sign-in and `HOST_AGENTS_JSON` (HTTPS collectors for lab03/lab04 with certificate pins) from Secrets through `envFrom`, which `k8s/anvilonix-monitoring` doesn't show. Moved with `deploy/docker/export-anvilonix-monitoring-from-k3s.sh` → `import-anvilonix-monitoring.sh` → `switch-anvilonix-monitoring-to-docker-host.sh`. The `0.1.1` image crashed on start (Dockerfile left out `hostCollector.js` and `sso-client.js`); fixed in `0.1.2`, which docker-host runs. K3s deployment scaled to 0, ArgoCD auto-sync off. Its Service (`192.168.1.178:8090`) has no selector and an EndpointSlice `anvilonix-monitoring-docker-host` → `192.168.1.223:8090`, which keeps anvilonix-dashboard's cluster-DNS `MONITORING_URL` working. On docker-host, `SSO_DASHBOARD_INTERNAL_URL` points at `http://192.168.1.180:8083` until anvilonix-dashboard moves. Rollback steps are in the switch script's header.
- **anvilonix-deploy** (2026-11-02): the repo held only a gitlink (added by b6b6648, no `.gitmodules`) to commit `7d6d367` of a repository that can't be found. Production had been hand-deployed up to `hardening-20261022-r1` (0.5.0) on 10-23, but on 10-26 ArgoCD replaced it within a minute with the manifest's `0.1.0` when b6b6648 added the Application, so it ran without workspace sign-in, account admin, settings or readiness checks until this move. The 0.5.0 code was recovered from that image (491a78a), the Dockerfile rebuilt from its build history, and released as published image `0.5.0`. `deploy/docker/migrate-anvilonix-deploy-from-k3s.sh` (run on docker-host) moved its settings and data volume; 0.5.0 reads 0.1.0's data files unchanged. Runs on docker-host port 8085. K3s deployment scaled to 0, ArgoCD auto-sync off; its Service (`192.168.1.179:8082`) has no selector and an EndpointSlice `anvilonix-deploy-docker-host` → `192.168.1.223:8085`.
- **anvilonix-gateway** (2026-11-02): production ran images built from code never committed (`cloudflare-20261015-r1`, `anvilonix-gateway-access:20261015-r1`); the source was recovered into `anvilonix-gateway/` and `anvilonix-gateway-access/` (2f4bc19) and released as published images `0.1.0` (Caddy 2.11.7 with the Cloudflare DNS module, and the Cloudflare Access verifier). The old `anvilonix-dashboard/deploy/gateway/Dockerfile` was removed. `deploy/docker/migrate-anvilonix-gateway-from-k3s.sh` (655d4dd, run on docker-host) wrote `config/` from the K3s ConfigMaps (backend trust, access profiles, the gateway's private CA) and `.env` from Secret `gateway-cloudflare-dns`, scaled the K3s gateway to 0, copied `gateway-state` (applied configuration and certificates) to `./state`, changed the saved admin origin to `http://anvilonix-gateway:2019`, and set anvilonix-dashboard's `GATEWAY_*` settings, so the dashboard's Gateway panel manages it again. It serves `192.168.1.223` ports 80 and 443; the Cloudflare module is present (`caddy list-modules`). Not managed by ArgoCD. Its K3s LoadBalancer `gateway-lan` (`192.168.1.181`) now has no endpoints; nothing pointed at it, so no forwarding was added. The app routes were repointed to docker-host addresses in the Gateway panel and checked. NPM remains the front door; no DNS or router forward points at the gateway yet. Rollback steps are in the script's header.
- **dashboard** (retired 2026-11-03): the old static nginx page, superseded by anvilonix-dashboard. Its K3s copy had been broken since 2026-10-27 (`ImagePullBackOff`, image gone from the K3s registry) and its ingress shared `dashboard.timsseclab.com` with anvilonix-dashboard. Never ran on docker-host. Removed: the `dashboard` namespace on K3s (no volumes or Secrets; its ArgoCD Application was no longer in the cluster), `dashboard/`, `k8s/dashboard/`, its ArgoCD Application, CI image job, poller entry and port-map row (8086 is free). Published images stay in the registry.

### Follow-ups found during Phase 3

- [x] Resume anvilonix-backups schedulers after checking them (remove `ANVILONIX_SCHEDULERS_PAUSED`, `docker compose up -d`). Checked 2026-11-03: not paused after all (`.env` has no `ANVILONIX_SCHEDULERS_PAUSED`; the running container's is empty), but nothing ran because every schedule and the one cluster policy are disabled. No snapshot schedules exist.
- [x] Choose which anvilonix-backups schedules to enable (Protection UI). Done 2026-11-03: the six S3-only schedules on incus-lab are on, all to target `f56587e9` (docker-host daily 02:00 UTC; the others weekly at 03:00 UTC, one per weekday); `Markdown-Test` (daily, target `16064a32`) paused. A manual S3 backup of cloudflared succeeded from docker-host. The docker-host schedule then deferred every 15 minutes from 11-04 02:00 UTC ("Full coverage is unavailable: anvilonix-storage is not marked dependent"): S3-only schedules always asked for full coverage, and docker-host's archive volume (~433 GB) isn't dependent, so docker-host itself had no backup since 10-20. Fixed 11-04 with anvilonix-backups `0.2.2` / anvilonix-dashboard `0.13.2`: an S3-only schedule can choose "System disk only" (a labeled partial archive without attached volumes); docker-host's schedule uses it. The archive volume holds backups themselves and is not backed up. Still to do: check the first scheduled runs, ~~add a Garage bucket expiry rule~~ (replaced by S3 retention in the app, below), delete the `3988b48e` leftovers. Original notes: The one source is `d9f1ad16` (incus-lab); its S3-only schedules (docker-host daily 02:00, five others weekly 03:00) have never run. The seven local schedules under `3988b48e` belong to a source that no longer exists (last ran 10-11 to 10-16); delete them. The backup disk is 91% full (45 GB free), so prefer S3-only; S3-only retention deletion isn't implemented (`DIRECT-S3.md` requires keep limits of 0), so cap growth with S3 retention (anvilonix-backups 0.2.3, below). The cluster policy (off) writes to local disk.
- [x] Add `192.168.1.223` to `HOST_AGENT_ALLOWED_IPS` on incus-lab03/lab04 (collectors refuse docker-host). Done 2026-11-03 (previous env files kept as `/etc/anvilonix-host-agent.env.pre-docker-host`); both show data in Monitoring. Their lists may still include K3s node addresses, which nothing uses now.
- [x] Move lab02 to the TLS collector (`checklists/incus-lab02-tls-host-collector.md`); commit the TLS `host_agent.py`, which is only on lab03/lab04. Done 2026-11-03: the TLS agent was copied from lab03 into `anvilonix-monitoring/agent/host_agent.py` (d1e141a); lab02 runs it with a new certificate (SHA-256 `314198fd…4c98c26`) and token, allowing `192.168.1.223` and its own address, and Monitoring shows its data. Its old collector is saved in lab02's `/root/host-agent-before-tls.tar` (holds the old token; delete once settled). Not yet registered with anvilonix-backups (`ANVILONIX_HOST_COLLECTORS`; checklist Phase 7).
- [ ] Wire incus-control's rename route (from `wip/unwired-features`) so Restore in place works; make the dashboard report the real error when a job fails instead of "Completion could not be confirmed".
- [x] anvilonix-dashboard `/healthz` reports a hard-coded `0.10.0`. Fixed in `0.13.1` (reads `package.json`).
- [x] Repoint NPM `monitor.timsseclab.com` → `192.168.1.223:8090` and `dashboard.timsseclab.com` → `192.168.1.223:8083`; point monitoring's `SSO_DASHBOARD_INTERNAL_URL` at `http://anvilonix-dashboard:8083`. Done 2026-11-03; monitoring sign-in through the dashboard checked.
- [x] Point anvilonix-dashboard's `DEPLOY_URL` at `http://anvilonix-deploy:8082` and NPM `deploy.timsseclab.com` → `192.168.1.223:8085`. Done 2026-11-03 (`DEPLOY_URL` was already set by the dashboard import).
- [x] incus-control's `ANVILONIX_PUBLIC_URL` (its link to Anvilonix Backups) pointed at `http://192.168.1.227:8081`, not a migration host; set to `https://incus-backups.timsseclab.com` (2026-11-03). On docker-host every app's internal URLs now use container names on `anvilonix-net`.
- [x] Once NPM and every app use docker-host addresses, remove the K3s forwarding (the selector-less Services and `*-docker-host` EndpointSlices for incus-control, anvilonix-backups, anvilonix-dashboard, anvilonix-monitoring, homepage-bookmarks, anvilonix-deploy). Done 2026-11-03 with `deploy/docker/remove-k3s-forwarding.sh`, which also removed the `anvilonix-dashboard` ingress; `192.168.1.175`–`.180` are released. Checked first: NPM had no forwards to `.170`–`.180`, and 10 minutes of docker-host's connection table showed nothing arriving from K3s nodes (the filter was checked against a known forwarded fetch). The deleted objects are saved on the workstation (`~/k3s-forwarding-backup-20261103-095142`; rollback `kubectl apply -f` it). Deployments, volumes and ArgoCD Applications stay until Phase 5; the ArgoCD Applications now show OutOfSync.
- [x] lab02 rebooted on 11-03 ~19:28 UTC: it lost its path to the Unraid iSCSI target (`10.10.10.4:3260`), sanlock couldn't renew its lease on the `unraid-test` lvmcluster pool, and wdmd let the watchdog reset the host. NPM (`npm-proxy01`) lived on that pool and lab02 had no saved iSCSI target, so every public site stayed down until the session was logged in again and the lock started. Fixed: NPM moved to lab02's `local-btrfs` pool (autostart on); lab02 left the pool's lock (`vgchange --lockstop`, iSCSI node startup `manual`, logged out) and its two initiator entries were removed from the Unraid target's ACL (11-04). Then (11-04) the two stopped test instances were deleted and the pool kept as 100 GB of project space: lab02 rejoined, and on lab02/lab03/lab04 the iSCSI target is saved with `node.startup automatic` and `iscsid`, `open-iscsi`, `sanlock` and `lvmlockd` are enabled at boot (lab03 and lab04 had `iscsid` and the lock services off, lab02 had no saved target). Incus remounts the pool on its own (it retries every minute), so short drops recover. The Unraid ACL lists exactly the three hosts (`…:35ed4c1b7a:incus-lab02/03/04`); a stale `…:01:8ca920cc4166` entry (no session, no logins in syslog, likely the dead incus-lab01) was removed 11-04.
- [x] `unraid-test` safeguard, stage 1 (11-04): lvmlockd's sanlock I/O timeout raised from 10 to 20 s on lab02/lab03/lab04 (`OPTIONS="--sanlock-timeout 20"` in `/etc/sysconfig/lvmlockd`, which the unit reads; each lease restarted and shows `io_timeout=20`). A host now survives ~160 s without the disk instead of ~80 s; the cost is a slower takeover if a host really dies. Never restart lvmlockd while a host holds the lease (`vgchange --lockstop unraid-test` first), or the watchdog resets it.
- [ ] `unraid-test` safeguard, stage 2: a second storage path. Each host has an unused second port on its 10 Gb storage card (lab02 `enp4s0f1`, lab03/lab04 `ens4f1`) and Unraid has `eth2`; cable them (ideally to a second switch), give them their own subnet (e.g. `10.10.20.0/24`), log in through both portals and use dm-multipath (installed on all three). All three hosts' storage links have dropped 2-3 times since boot (`carrier_changes` 4-6), which points at the shared switch or Unraid's `eth1` rather than one cable; lab02's 11-03 journal for 19:15-19:30 UTC still to check.
- [x] S3 retention (11-04, anvilonix-backups `0.2.3`, dashboard `0.13.3`): S3-only schedules' keep-last / keep-days limits now apply to the bucket after each scheduled archive verifies (manifest, then archive, then catalog row; interrupted prunes finish next run). Always kept: the newest archive, manual archives, paired components, volume and database archives, and archives a recovery is using; paired schedules still need both limits at zero. Chosen over a Garage lifecycle rule, which would delete archives behind the catalog (`DIRECT-S3.md`). Limits set 11-04 (docker-host keep last 7, the five weekly ones keep last 4); confirm the first `s3-archive-pruned` log line. Garage `incus-backups` (192.168.1.222:9000, target `16064a32`, now used only by the paused `Markdown-Test` schedule and the disabled cluster policy) got an `abort-incomplete-multipart` lifecycle rule (3 days) on 11-04, set with a temporary owner key that was then deleted; it had 8 unfinished uploads (7.7 GB) next to 126.5 GB in 30 objects. The six active schedules write to RustFS `lab-backups` (192.168.1.165:30292, target `f56587e9`), not Garage: a RustFS app on the TrueNAS server, not on K3s. Its bucket lives in the TrueNAS app volume `HomeLabPool/ix-apps/app_mounts/rustfs/s3_data` (133 GB on 11-04). TrueNAS snapshot tasks refuse `ix-apps` datasets, so TrueNAS cron job 1 (root, daily 05:00 TrueNAS time) runs `zfs snapshot …@rustfs-<date>` and destroys all but the 14 newest `@rustfs-` snapshots; verified with a manual run on 11-04. The snapshots belong to the app volume, so deleting the RustFS app deletes them too; moving the data to a host-path dataset (e.g. `HomeLabPool/rustfs`) would allow normal snapshot tasks and replication. Same rule set there on 11-04 (RustFS accepted it; the bucket had no unfinished uploads).
- [x] Poller: a release's first pull failed while CI was still building its image. Since 11-04 (c7f9a08) it checks the registry first and waits quietly, failing only after 30 minutes; first seen working on the 0.13.2 release.
- [x] RustFS stopped (11-05): the 02:00 docker-host and 03:00 linkwarden S3 runs failed with `ECONNREFUSED 192.168.1.165:30292`; the RustFS app on TrueNAS was stopped (TrueNAS itself up). Started it; both runs redone by hand. Nobody was told because the failure webhook had never been configured. Fixed in anvilonix-backups `0.2.4` (an ntfy flavor; needs-review runs and a schedule deferring for 2 hours now alert too) and anvilonix-dashboard `0.13.4` (Create backup starts from the instance's schedule; it had defaulted to full coverage and no transfer limit, which blocks docker-host and linkwarden). Why RustFS stopped: not investigated (decided 11-06). Monitoring now alerts within about 30 s if RustFS goes down, and a failed backup alerts too; look at the TrueNAS app events if it happens again.
- [x] Configure the ntfy topic in Backups → Notifications and send a test. Done 11-05; the test arrived.
- [x] A Monitoring health check on RustFS `/health` (`http://192.168.1.165:30292/health`), to catch an outage before a schedule runs into it. Done 11-05 in anvilonix-monitoring `0.1.4` (`SERVICE_CHECKS_JSON`, ntfy via `NOTIFY_URL`); tested end to end: RustFS stopped 03:25 UTC 11-06, "down" alert after two checks, "recovered" alert 45 s later.
- [x] anvilonix-monitoring `/healthz` reports no version either. Fixed in `0.1.5`.
- [x] anvilonix-backups `/healthz` reports no version (the dashboard's does). Fixed in `0.2.5`.
- [x] Queue lock (11-05/06): a manual linkwarden S3 backup (19:11 UTC 11-05, incus-lab02, a 5 GiB transfer limit) stopped after 7.5 minutes of upload and ended needs-review, over its limit (confirmed: the 11-06 re-run made a 6.2 GB archive; the error was "Streaming archive exceeds its reviewed bound", not recorded then). The safety queue kept its lock, so every backup deferred from 02:00 UTC 11-06 (docker-host's stuck-deferral alert fired at 04:08). Checked on incus-lab02: no Incus operation, no leftover backup volume. anvilonix-backups `0.2.5` added an admin **Backup queue lock** release (lock ID, instance name typed back, a note; logged and kept), keeps the real cause on failed or needs-review runs, and alerts on manual runs too. The lock was released 11-06 after the deploy. docker-host's run after the release succeeded (11-06). Still to do: ~~re-run linkwarden with a higher limit~~ done 11-06 (6.2 GB); linkwarden's schedule transfer limit set to 10 GiB (about 1.5x), 11-06. Since anvilonix-backups `0.2.6` an upload the engine stops itself (over its limit, or the 6-hour deadline) asks Incus whether the export ended and, if so, fails the run and keeps the queue open instead of locking it; 0.2.5's "real cause" fix had also missed that the S3 path replaced the error with a generic one. ~~Stale records to tidy~~ done 11-06: the docker-host run from 10-02 still shown as "running" and cloudflared's needs-review from 10-09 were removed from `data/backups.json` with Backups stopped (210 → 208 runs; no diagnostics files); the previous file is `data/backups.json.pre-cleanup-*`. The interruption-review API (`review-run`) had no dashboard UI; anvilonix-dashboard `0.13.5` adds **Review interruption** to such runs in backup history.
- [ ] Gateway: route hostnames don't resolve to `192.168.1.223`; to use it for LAN access, add local DNS records or point NPM/the router at it. HTTP/3 is off (compose publishes TCP only).
- [x] Remove `deploy/docker/k3s-migration-access.yaml` from the cluster (every app that needed it has moved; its token expires 2026-11-04 regardless). Done 2026-11-03; the service account is deleted, so its token no longer works. Delete docker-host's `/root/.kube/config` (and kubectl, if unwanted).

## Phase 4 — Bare-metal install path

For each app that users install (incus-control, anvilonix-backups, anvilonix-dashboard, anvilonix-monitoring, homepage-bookmarks, ansible-incus). Done 2026-11-04 for incus-control, anvilonix-backups, anvilonix-dashboard, anvilonix-monitoring and anvilonix-deploy (added to the list). homepage-bookmarks is skipped: it is early-stage and may be retired (its install, 36c4d1d, was reverted in the next commit). ansible-incus is off the list too (decided 2026-11-04).

- [x] `deploy/systemd/<app>.service` (shipped in each app as `systemd/<app>.service` instead): dedicated system user, `WorkingDirectory=/opt/<app>`, `EnvironmentFile=/etc/<app>/<app>.env`, `StateDirectory=<app>`, `Restart=on-failure`, basic hardening (`NoNewPrivileges`, `ProtectSystem=strict`, `ReadWritePaths` for data).
- [x] README "Install on bare metal": supported Node version, `npm ci --omit=dev`, file layout, env file, enabling the unit, upgrading, backing up.
- [x] Extra notes for incus-control (where mTLS client cert/key and pinned server certs live, permissions) and anvilonix-backups (storage path, S3 credentials).
- [x] Test each install in a fresh Incus container (Ubuntu 26.04 and Debian), following only the README.

Progress:

- **incus-control** (2026-11-03, `0.2.0-alpha.34`): done. New `DATA_DIR` setting moves every data file (unset in Docker, so nothing changes there). The unit is the app's own `systemd/incus-control.service` rather than `deploy/systemd/` (it ships with the app); user `incus-control`, code in `/opt/incus-control`, settings and the mTLS client credential in `/etc/incus-control`, data in `/var/lib/incus-control` (`StateDirectory`), the usual sandboxing. README "Install on bare metal" covers install, upgrade, backup and moving from Docker. Tested by following only the README in fresh containers: Debian 13 (Node 20.19) and Ubuntu 26.04 (Node 22.22): service up, sign-in, data written only to `/var/lib/incus-control`. The test found `users.json` world-readable (created by `bin/init.js` under the shell's umask); the README now runs it under `umask 077`.
- **anvilonix-backups** (2026-11-03, `0.2.1`): done. No code change (every path was already a setting). `systemd/anvilonix-backups.service`: user `anvilonix-backups`, code in `/opt/anvilonix-backups`, settings in `/etc/anvilonix-backups`, data and local archives in `/var/lib/anvilonix-backups` (`StateDirectory`; mount another disk at `storage/`), Docker-source staging in `/var/cache/anvilonix-backups` (`TMPDIR`, because Debian's `/tmp` is RAM-backed). S3 keys and source certificates are stored encrypted in the data files, so no credential files. The README's install replaces the old unscripted Incus-container notes; `deploy/incus-redeploy.sh` now keeps the code root-owned. Tested in fresh Debian 13 and Ubuntu 26.04 containers: service up, sign-in, data only in `/var/lib`.
- **anvilonix-dashboard** (2026-11-03, `0.13.1`): done. No code change for the install (`DATA_DIR`, `PORT`, `HOST` and the gateway file paths were already settings; sign-in goes through Incus Control, so no local admin). `systemd/anvilonix-dashboard.service`: user `anvilonix-dashboard`, code in `/opt`, settings in `/etc/anvilonix-dashboard`, data in `/var/lib/anvilonix-dashboard`. Node 20 is enough (only the optional `WORKSPACE_STORE=sqlite` needs 22.5+). Tested in fresh Debian 13 and Ubuntu 26.04 containers, signing in through production Incus Control. The release also fixes `/healthz`, which reported a hard-coded `0.10.0`.
- **anvilonix-monitoring** (2026-11-04, `0.1.3`): done. No code change. It keeps no data and has no npm dependencies, so `systemd/anvilonix-monitoring.service` uses `DynamicUser` with no writable paths; settings in `/etc/anvilonix-monitoring`. Tested in fresh Debian 13 and Ubuntu 26.04 containers (service up as the dynamic user, login works; collection used a placeholder token, so it reported the expected Incus Control error).
- **anvilonix-deploy** (2026-11-04, `0.5.1`): done. No code change (every data path and the config file were already settings). `systemd/anvilonix-deploy.service`: user `anvilonix-deploy`, code in `/opt`, settings in `/etc/anvilonix-deploy`, data in `/var/lib/anvilonix-deploy`. Tested in fresh Debian 13 and Ubuntu 26.04 containers: service up, sign-in, data only in `/var/lib`. Its test suite is a single smoke test, so the container test is most of its coverage.

## Phase 5 — Retire K3s

After every app has run on `docker-host` for a week without rollback:

- [ ] Final copy of anything still on Longhorn that matters; snapshot or export PVCs for safekeeping.
- [ ] Delete ArgoCD applications, then ArgoCD itself.
- [ ] Remove `k8s/`, `argocd/`, `talos/`, and Kubernetes sections of READMEs and `AGENTS.md`.
- [ ] Mark `docs/superpowers/plans/2026-09-29-k3s-cluster-rebuild-runbook.md` as superseded.
- [ ] Decommission the cluster nodes or return them to the Incus pool.

## Open questions

- ~~Is anvilonix-gateway still needed now that NPM terminates HTTPS?~~ Kept as an install option (2026-11-02).
- Should published images be public (users pull without logging in) or private for now?
- Does `docker-host` need its own backup (host-level) beyond what anvilonix-backups covers for the apps?
