## Native infrastructure milestone (0.3.0)

Infrastructure now includes **Create instance** for Linux containers and virtual machines.
The wizard discovers architecture-compatible remote images and local images, profiles,
storage pools, bridge/managed OVN networks and online cluster members. It reviews the selected
creation request before exact-name confirmation. Optional cloud-init is passed only to
Control and excluded from durable history. Existing profiles supply inherited devices
and configuration; Control resolves the root device and VM agent/config drives.
Creation and initial start are separate from guest boot or application readiness.

Instance deletion requires exact-name confirmation and a live UUID match immediately
before execution; a replacement instance with the same name is rejected.

Instance details now offer an embedded **Terminal** and read-only **Boot output**.
Terminals use the existing Control interactive shell transport through Dashboard's
same-origin WebSocket bridge. VM shells require a functioning guest agent. Running VMs also
offer a **Graphical console** (SPICE) through the same bridge; containers do not have a VM SPICE
hardware console. Graphical sessions use separate one-use tickets per channel, the same
administrator re-checks and a 20-minute limit, and disable audio, clipboard and file transfer. Terminal opening/closing is journaled; commands and output are not.
One-use tickets expire after 30 seconds and require the requesting browser's session
cookie and origin. Existing administrator identity is checked at connection and every
15 seconds; logout/revocation closes the session. A session lasts at most 20 minutes,
with at most two terminals per login and sixteen globally. Both proxy hops must support
WebSocket upgrades. Xterm's generated style elements use per-page CSP nonces; the
vendored file has a small nonce patch at its two style creation sites.

# Anvilonix unified application — early access

The unified workspace at `/workspace/` is the only interface. The previous
overview at `/classic/` is retired; old links redirect to `/workspace/`. Incus
Incus Control's own web UI was removed (0.2.0-alpha.63): Control runs as the
backend for sign-in and every Incus action.

Native workflows include shared Incus connection registration/edit/unregister,
live instance/device details, CPU/memory/description editing, graceful power
actions, 25 built-in template deployment with cloud-init review, readiness
rechecks, and deletion of identity-bound native deployments. Backup requests use
Control's existing authenticated protection integration when configured.
Monitoring and backup status remain native views of the existing engines.

Operations and native deployment records persist in `/data` (a named Compose
volume). A single process owns the file stores: keep one replica
and the Recreate strategy. Pending/running operations become `needs-attention`
after restart; they are never replayed. Do not retry an uncertain operation until
you inspect its target. History must be included in your application backups.
No credentials or rendered cloud-init are written to these records. The operation
journal is not a transactional scheduler or an HA database.

Authentication still uses the existing Control administrator identity. Each
native mutation uses that user's upstream session and checks the role again before
execution; integration service accounts are not used for these mutations. Session
cookies remain in memory and a restart requires sign-in. Automatic readiness
checks need an active administrator session and stop after 30 minutes. There are
no new user roles or delegated privileges in this release.

Incus connections use HTTPS server fingerprint pinning and Control's existing
client certificate. Before registering a server, trust that client certificate on
the Incus server and independently verify the server's SHA-256 fingerprint. The
workspace does not disable TLS validation or auto-trust new servers.

Migration still to complete:
shared local identity (a single user directory is not built; provisioning, password resets and deletion in Deploy/Backups, Control user management, a read-only audit and read-only viewer/operator access exist), unified connection credentials (not built on purpose: Control and Backups already agree on the single cluster and a read-only consistency check reports drift; see docs/connection-consistency.md), a shared database and
separate worker processes (deliberately not built: operations use the administrator's in-memory Control session; an optional SQLite store exists, see docs/workspace-store.md, and interrupted jobs are reconciled on the next sign-in, see docs/reconciliation.md). Existing app data is retained in its original stores;
new native deployments are recorded only in the workspace store and do not appear
in the old Deploy history. This avoids dual writes during the transition.

Runtime configuration and legacy SSO setup are described below. Add `DATA_DIR`
(default `/data`) and ensure it is writable by UID/GID 10001.

---

# Anvilonix Dashboard

A standalone, live-data workspace for Incus Control, Deploy, Monitoring, and Backups. Includes app launch tiles, fleet health, node CPU/memory, active Control alerts, stored backup status, recent Control audit and Deploy history, and deployed-service links.

## Run

Requires Node 20+ (22.5+ for the optional `WORKSPACE_STORE=sqlite`). `npm ci`, copy `.env.example` to `.env`, set a random 32+ character SESSION_SECRET and your integration URLs/credentials, then `node --env-file=.env server.js`. Or run it with Docker (below). Dashboard listens on 8083.

### Install with Docker

Needs Docker Engine with the Compose plugin.

```bash
docker network create anvilonix-net  # once per host; shared by the Anvilonix apps
cp .env.example .env                 # then set SESSION_SECRET and the integration URLs
docker compose up -d
```

This runs the published image `registry.timsseclab.com/kf4bzt/homelab/anvilonix-dashboard`, at the version pinned in
`docker-compose.yml`. To run another version, set `IMAGE_TAG` in `.env`; to upgrade,
`docker compose pull && docker compose up -d`. It listens on port 8083 (`PUBLISH_PORT`).

Workspace data is stored in the `workspace-data` Docker volume; back it up.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

### Install on bare metal

Runs from systemd as an unprivileged user, with the code read-only in
`/opt/anvilonix-dashboard`, settings in `/etc/anvilonix-dashboard` and data in
`/var/lib/anvilonix-dashboard`. Needs Node.js 20 or newer at `/usr/bin/node` (the distribution package is fine), npm, `git`,
`openssl`, and a reachable Incus Control (you sign in with its administrator accounts, so
there is no separate admin to create). Run as root:

```bash
# 1. Code and dependencies (a release tag; bare metal needs 0.13.1 or later).
git clone --depth 1 --branch anvilonix-dashboard-v0.13.1 \
  https://gitlab.timsseclab.com/kf4bzt/homelab.git /root/homelab-src
cp -a /root/homelab-src/anvilonix-dashboard /opt/anvilonix-dashboard && rm -rf /root/homelab-src
(cd /opt/anvilonix-dashboard && npm ci --omit=dev)
chown -R root:root /opt/anvilonix-dashboard && chmod -R a+rX,go-w /opt/anvilonix-dashboard

# 2. Service user and settings. Set INCUS_CONTROL_URL to your Incus Control.
useradd --system --user-group --no-create-home --home-dir /nonexistent \
  --shell /usr/sbin/nologin anvilonix-dashboard
install -d -m 0750 -o root -g anvilonix-dashboard /etc/anvilonix-dashboard
install -m 0600 /dev/null /etc/anvilonix-dashboard/anvilonix-dashboard.env
printf '%s=%s\n' PORT 8083 HOST 0.0.0.0 SESSION_SECRET "$(openssl rand -hex 32)" \
  INCUS_CONTROL_URL http://127.0.0.1:8080 > /etc/anvilonix-dashboard/anvilonix-dashboard.env
# The other integrations (Deploy, Monitoring, Backups, workspace sign-in, Gateway) are
# optional; copy the ones you use from .env.example's "App settings" into this file.

# 3. Start it.
install -m 0644 /opt/anvilonix-dashboard/systemd/anvilonix-dashboard.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now anvilonix-dashboard
sleep 3; curl -fsS http://127.0.0.1:8083/healthz
```

The service can write only `/var/lib/anvilonix-dashboard`; logs go to the journal
(`journalctl -u anvilonix-dashboard`). For the Gateway panel, put the gateway's trust and
access profiles and its CA anywhere readable by the `anvilonix-dashboard` group (for example
under `/etc/anvilonix-dashboard/gateway/`) and point `GATEWAY_BACKEND_TRUST_FILE`,
`GATEWAY_ACCESS_FILE` and `GATEWAY_CA_FILE` at them.

**Upgrade:** `systemctl stop anvilonix-dashboard`, replace `/opt/anvilonix-dashboard` with the
new release (step 1), then `systemctl start anvilonix-dashboard`.

**Back up** `/var/lib/anvilonix-dashboard` (deployments, operations, gateway routes and
history) and `/etc/anvilonix-dashboard`.

**Moving from Docker:** stop the container; copy the contents of the `workspace-data`
volume (`docker run --rm -v anvilonix-dashboard_workspace-data:/data -v "$PWD":/out alpine
cp -a /data/. /out/workspace-data/`) into `/var/lib/anvilonix-dashboard` and
`chown -R anvilonix-dashboard:anvilonix-dashboard` it; put the `.env` app settings in
`anvilonix-dashboard.env`.

### Sign in

Sign in with an existing **Incus Control administrator** account. Dashboard verifies it against Control and retains only the upstream session cookies in server memory; passwords are not persisted. Control identity and role are checked again on authenticated requests. Initial release is administrator-only because the other apps expose installation-wide data through integration accounts. Restarting Dashboard signs users out. This release uses one replica; sessions and pending sign-in codes are intentionally not shared across replicas.

### Activity

The **Activity** page (administrators) is one timeline, newest first, of sign-ins
and every change made through Incus Control or this Dashboard (Control's audit
trail, including API tokens, Jarvis and GitOps), alerts raised and resolved
(Control's and Monitoring's), and Backups runs, cancels, schedule changes and
recoveries (Backups 0.6.0 or later). Filter by source, person, problems only or
text. A source that does not answer is named at the top, never silently left out.

### Phone app and push notifications

The Dashboard installs as an app and can show alerts as push notifications on each device
(Monitoring → Push notifications; Incus Control 0.2.0-alpha.72 or later). See
[docs/mobile-app.md](docs/mobile-app.md).

## Connections

Configure server-side origins using INCUS_CONTROL_URL, DEPLOY_URL, MONITORING_URL, BACKUPS_URL. Configure browser launch origins separately using DEPLOY_PUBLIC_URL, MONITORING_PUBLIC_URL, BACKUPS_PUBLIC_URL. Incus Control has no launch link: its UI is retired and the Dashboard is its interface. URLs must be HTTP(S) origins without a path or embedded credentials.

Deploy uses its own installation's DEPLOY_USERNAME and DEPLOY_PASSWORD. Monitoring uses MONITOR_USERNAME and MONITOR_PASSWORD. Backups uses the read-only BACKUPS_STATUS_TOKEN for `/api/status`; do not provide its write-capable trigger token. Keep credentials in a Kubernetes Secret or an ignored `.env` file. Dashboard never exposes these credentials to the browser. No direct Incus certificates or storage credentials are needed.

Sources refresh every 30 seconds in the browser, with a 15-second per-user cache. Failed sources show Unavailable rather than retained green status. Monitoring samples older than 90 seconds, or with collection errors, show Stale. A failed browser refresh explicitly marks the displayed snapshot as stale. A running instance is not application health. Backup files are not proof of restore verification; that status is labeled not reported. API data is rendered as escaped text and external links are restricted to HTTP(S).

## Optional workspace sign-in

The optional `sso-client.js` adapter adds `/sso/start` and `/sso/callback` in each app. Existing login methods remain available. Dashboard is the sign-in broker backed by Control's administrator login; this small suite-specific bridge is **not** an OpenID Connect provider.

Each app needs SSO_APP_ID (deploy/monitoring/backups), its own random 32+ character SSO_SECRET, SSO_DASHBOARD_URL (browser origin), SSO_DASHBOARD_INTERNAL_URL (server-to-server origin), and SSO_PUBLIC_URL (that app's browser origin). Dashboard needs the matching SSO_DEPLOY_SECRET / SSO_MONITORING_SECRET / SSO_BACKUPS_SECRET. Public URLs must agree with Dashboard's app launch origins. Leave secrets absent to disable the feature.

Launch tiles then use `/sso/start`. The app generates a browser-bound state with a 60-second expiry. Dashboard issues an opaque, app-bound, one-use code expiring in 30 seconds and redirects only to its fixed configured callback. The app redeems the code server-to-server with its unique secret. Deploy and Backups look up an **existing matching username** and use its **local persisted role**; the bridge does not create users or grant roles. Monitoring retains its existing Basic login and optionally accepts an 8-hour workspace session. Portal and destination app logout are separate; Dashboard logout does not invalidate sessions already issued by the other apps. Monitoring workspace sessions end at `/sso/logout` or on expiry/restart.

Use HTTPS for browser origins in production, secure cookies, and a trusted private network or TLS for back-channel calls. TLS termination must overwrite forwarded headers; set TRUST_PROXY=true only when traffic reaches the app through a trusted proxy. LAN HTTP is a trial configuration, not a recommendation for internet access. Do not deploy multiple replicas without replacing the in-memory session/code/state stores.

## Hostname

Publish the app behind a reverse proxy that terminates HTTPS (the homelab uses NGINX Proxy Manager, forwarding dashboard.timsseclab.com to port 8083 on docker-host). Set COOKIE_SECURE=true and TRUST_PROXY=true when browsers reach it over HTTPS through that proxy. The compose file does not configure your reverse proxy or any tunnel. Do not claim the public hostname is live until verified.

## Tests

`npm test` covers authenticated isolation, admin authorization and role revocation, logout, origin checks, login throttling, unavailable sources, monitoring freshness, app-link ports and data minimization, fixed SSO callbacks, secret verification, code expiry/replay/audience, browser state, and preservation of local roles.

### Graphical VM console (0.4.0)

Running VMs have a native **Graphical console** action. The browser uses the
vendored LGPL spice-html5 client; Dashboard requests a scoped console grant from
Control, and Control proxies Incus's pinned, mutually authenticated VGA operation.
One Incus control connection owns multiple data channels. No public SPICE ports,
guest certificate distribution or guest-agent dependency is needed for the display.
Containers retain their interactive terminals; they have no VM hardware display.

Grants are administrator-only, last at most 20 minutes, and allow two sessions per
login / 16 globally. Each channel uses a separate 30-second one-use ticket bound
to the login cookie and origin. Grants allow 12 simultaneous/pending channels;
role/session revocation is checked every 15 seconds. Closing the dialog releases
all channels and the Incus control connection. Lost browsers expire at the grant
deadline. Screen data and keystrokes are excluded from durable operation history.
This release supports one display plus keyboard/mouse; audio, clipboard, USB and
file transfer are disabled. Browser-reserved keyboard shortcuts may remain local.

Control must include `lib/spiceGateway.js`; an older Control build will leave
Graphical console unavailable without affecting Terminal or other operations.
Vendor source, provenance and license texts are served under `/vendor/spice-html5/`.

### Native Protection inventory (0.5.0)

Protection now shows local backup coverage for the live Incus fleet, schedules
(in UTC), retention settings, the latest 100 engine runs, and paginated local
recovery points. A source is bound to Control only when its HTTPS endpoint and
normalized certificate fingerprint match exactly and the mapping is unique.
Duplicate identities, missing mappings and unreachable servers remain explicit;
instance names alone never establish protection. Retained backups for deleted
workloads and Docker sources remain browsable in the recovery inventory.

Local export and off-site copy outcomes are displayed separately. Recovery-point
presence is storage evidence only: integrity and restore verification are not
reported. Remote storage inventories are not queried. Policy editing, destination
credentials, restore execution and restore verification remain in Backups.

The Backups engine advertises `protectionInventory` and provides sanitized recent
run metadata on its existing token-gated status endpoint. Local inventory reads
use `/api/status/recovery-points/:sourceId/:instance?offset=0&limit=25` under the
same read-only token. Dashboard proxies a fixed read path after checking the
current Control administrator session; it never sends the token to the browser.
Backup submission still uses the existing Control trigger and typed instance-name
confirmation. Viewing Protection does not start, restore, prune or delete backups.

The read-only engine view marks a `running` record that predates the current
single engine process as **Needs review**. Completion is unconfirmed after a
restart; the durable run record is preserved and no backup is retried automatically.

**Cancel run** (with Backups 0.4.0) appears on runs that need review. Backups
checks that Incus shows nothing running on the instance, then shows whether the
backup queue lock is held for it. After the operator types the instance name and
a reason, the run is recorded as **Cancelled**, and a lock held for that instance
is released, so queued and scheduled backups run again. Nothing is deleted or
retried.

### Native protection schedules (0.6.0)
Protection supports instance schedule creation, editing, pausing and reviewed repair from removed sources. Dashboard exchanges an audience-bound, single-use, 30-second SSO code scoped to schedule management; Backups checks its persisted local operator/admin role on every preview and apply. The read-only status token remains read-only. Source endpoint and fingerprint must match uniquely in Control and Backups.

Repairs require an existing same-name instance on the explicitly chosen source and no destination schedule. A single atomic store write pauses the original schedule, adds the replacement and records the actor and before/after audit. Files and run history stay at the original source identity. Repaired rows remain visible. Concurrent changes invalidate the review. Saving does not run or prune backups; future runs apply retention. Active exports are not cancelled by schedule edits. Restore and destination credential management remain in Backups.

### Native Monitoring (0.7.0)
The unified Monitoring page now includes nodes, host collector status, workload filters/sorting, CPU consumption versus allocation, memory usage, root disk footprint, per-node/shared pool scope and volume drilldowns. It reads the existing Monitoring snapshot; no collector or host configuration changes are required.

The server returns an allowlisted projection, omitting credentials and raw collector error strings. Zero remains distinct from unavailable. Freshness uses the collector interval (at least 90 seconds, or three polling intervals); failed collection, missing timestamps and future clock skew are shown explicitly. Partial collection is shown independently of connectivity. Details refresh with the workspace snapshot, and removed measurements become unavailable.

The engine retains current samples only: there is no trend history, alert rule editor or application-readiness inference. Storage rows are not summed because shared pools, filesystems, thin volumes and snapshots can overlap. Volume details are bounded to 1,000 items per pool and show the 20 largest reported footprints. Alert rules and collector settings remain in their existing engines.

### Native Infrastructure resource browser

Each shared Incus connection now has a **Resources** button in Infrastructure.
It loads networks, storage pools, profiles and cluster members on demand, with
selected detail views for networks, pools and profiles. Requests use the current
Control administrator session; no new credentials, service accounts or permissions
are introduced. Inventory reads are read-only. Native profile resources and managed bridge creation are described below.

Detail projections exclude credentials, cloud-init, arbitrary configuration and
host filesystem paths. Failed resource/membership reads are distinct from empty
inventories. Profile references count all reported uses, not just current instances.
Storage capacity is reported by the connected endpoint and is not summed across
pools or cluster members; zero or missing capacity is shown as unavailable.
Control can report clustering disabled after an upstream discovery failure, so the
browser does not treat that response as proof that the server is standalone.

### Native profile resource editing

Infrastructure → Resources → profile → **Edit profile resources** supports CPU,
memory and description with a five-minute review, all reported instance references
and exact-name confirmation. Devices, cloud-init and advanced configuration are
preserved. Changed settings/references reject stale reviews; Incus If-Match protects
configuration writes. Profile assignment is not locked across the cluster, and
local settings/later profiles can override these limits. No restart is requested.
See `docs/profile-editing.md` for conflict and recovery behavior.

### Native managed bridge creation

Infrastructure → Resources → **Create managed bridge** reviews a new bridge's
private IPv4 gateway (or none), DHCP, NAT, MTU and cluster members before exact-name
confirmation. Creation uses a five-minute session/connection-bound review and a
durable operation record. Existing names, reported Incus subnet overlap, stale
inventory and unavailable/offline members are rejected. Cluster creation stages
pending member definitions before finalizing the shared configuration.

Defaults disable IPv4/DHCP/NAT; IPv6 is disabled in this first flow. A bridge is local
to each member; cross-host connectivity needs routing or OVN. LAN/VPN/Kubernetes/
host routes require separate subnet review. Partial/uncertain results remain for
inspection and are never automatically deleted or retried. No instances/profiles
are attached by creation. See `docs/bridge-networks.md`.

### Native instance snapshots

Inspect an instance → **Snapshots** lists local checkpoints and reviews creation
of a disk-only snapshot. The review binds the current UUID/state, root pool, snapshot
inventory, inherited expiry policy and connection before exact-name confirmation.
Btrfs/ZFS/Ceph creation requires reported free space above max(2 GiB, 15%). Busy
operations on the selected instance (or unknown operation scopes), unknown capacity and dependent custom volumes block creation.
Other attached data needs separate protection; applications are not quiesced and
memory is not saved. Local snapshots do not replace separate backups. Snapshot
rollback/deletion and scheduling remain in Control. See `docs/local-snapshots.md`.

Native snapshot restore and deletion are available in the instance Snapshots drawer. Both require a short-lived review and exact instance/snapshot confirmations. Restore requires a stopped instance, disk-only snapshot, matching pool and dependent-volume safeguards; it leaves the instance stopped. Current configuration and snapshot changes invalidate reviews. See [local snapshot behavior and limits](docs/local-snapshots.md).

VM reliability: creation/start failures retain the instance and show curated boot guidance, including Secure Boot compatibility. Running Linux VMs with systemd and a working guest agent now offer an explicit reviewed Guest shutdown action, with UUID checks and no force-stop fallback. See [VM reliability behavior and limits](docs/vm-reliability.md).

Native NIC management is available under Inspect instance → Network interfaces, with member-specific choices, stopped-instance reviews, inherited-device protection and conditional writes. See [network-interface behavior and limits](docs/network-interfaces.md).

Reusable CPU/memory resource profiles can be created in connection Resources and attached/detached through the instance Resource profiles drawer. Reviews show effective limits and explicit override precedence, with stopped-state and conditional-update safeguards. See [resource-profile behavior and limits](docs/resource-profiles.md).

Standalone servers can create loop-file/directory storage pools, grow loop-file pools and delete unused pools from Infrastructure → Resources, with reviewed exact-name confirmation. See [storage pool behavior and limits](docs/storage-pools.md).

Standalone managed bridges can have description, NAT and MTU edited, and unused bridges deleted, with the same review. See [bridge change behavior and limits](docs/bridge-changes.md).

Profile nic/disk/gpu/proxy devices and advanced config can be edited with the same review; untouched settings and cloud-init are preserved. See [profile settings behavior and limits](docs/profile-settings.md).

Alert rule thresholds, enabled states and the digest schedule can be edited from Monitoring; webhooks can be added, replaced, removed and tested with write-only secrets. See [alert configuration](docs/alert-config.md).

Custom and community templates can be imported (with a full cloud-init review), exported and removed from Deploy. See [custom templates](docs/custom-templates.md).

Protection supports a reviewed source-wide backup policy (requires the matching Backups engine update). See [backup policy](docs/backup-policy.md).

Local recovery points can be deleted with a reviewed, audited flow (requires the matching Backups update). See [backup deletion](docs/backup-deletion.md).

Administration → Identity audit compares Control users with Deploy and Backups accounts (read-only; requires the matching Deploy and Backups updates). See [identity audit](docs/identity-audit.md).

Administration → Connection check shows where Control connections and Backups sources disagree (read-only). See [connection consistency](docs/connection-consistency.md).

Operations, deployments and custom templates can optionally use SQLite (`WORKSPACE_STORE=sqlite`, off by default until it has been through a restore drill). See [workspace store](docs/workspace-store.md).

Administration → Users manages Control accounts (add, role, password reset, delete) with exact-username confirmation. See [user management](docs/user-management.md).

Control viewer and operator accounts can sign in to a read-only workspace; every management route stays administrator-only. See [read-only roles](docs/read-only-roles.md).

Local and S3 recovery points can be restored in place by moving the original aside (rename, never delete) and running the reviewed restore under its name. Requires matching Control and Backups updates. See [restore in place](docs/restore-in-place.md).

S3 backup destinations can be added, edited, tested and deleted with write-only credentials (requires the matching Backups update and a local Backups administrator account). See [backup destinations](docs/backup-destinations.md).

Identity audit can create missing Deploy and Backups accounts (single-sign-on only) and align their roles to Control's. See [account provisioning](docs/account-provisioning.md).

Identity audit also resets passwords and deletes accounts in Deploy and Backups, with exact-username confirmation. See [account provisioning](docs/account-provisioning.md).

Work interrupted by a restart is never replayed, but on the next administrator sign-in Dashboard checks it against live state and resolves jobs whose effect is visible. See [reconciliation](docs/reconciliation.md).

Next milestone candidates: see the [Incus Control parity audit](docs/control-parity-audit.md) for what Control can do that Dashboard cannot, ranked.

Administrators can acknowledge alerts and see Incus, image and guest update status (with rescan and per-instance checks); every signed-in role can change its own Control password. See [alerts, updates and password](docs/tier1-alerts-updates-password.md).

The instance Diagnostics workflow supports bounded live console logs with pause/resume, local search and download. See [live logs](docs/live-logs.md).

Local image inventory and reviewed cached-image cleanup: [workflow and safeguards](docs/local-images.md).

Overview confidence, endpoint health and reversible recommendation dismissal: [workflow and data coverage](docs/infrastructure-confidence.md).

Administration release versions, health probes and palette checksums: [App releases](docs/app-releases.md).

Searchable native history and conservative snapshot outcome inspection: [Operation diagnostics](docs/operation-diagnostics.md).

Read-only configuration dependency graphs, source coverage and mapped alert signals: [Infrastructure topology](docs/infrastructure-topology.md).

Topology impact planning and existing reviewed maintenance handoffs: [Maintenance preview](docs/maintenance-preview.md).

Reviewed creation, editing and deletion of topology dependencies: [Service declarations](docs/service-declarations.md).

Recorded maintenance baselines, preparation checks and post-maintenance observations: [Maintenance runs](docs/maintenance-runs.md).

Unplanned host-loss model and N-1 readiness: [Host failure simulation](docs/failure-simulation.md).

Proof that a backup recovers — isolated restore, boot, in-guest checks, cleanup: [Restore drills](docs/restore-drills.md).

Reviewed per-rule port forwards on managed bridge and OVN networks: [Network port forwards](docs/network-forwards.md).

HAProxy load balancers with generated, validated configuration and backend health: [Load balancers](docs/load-balancers.md).

The Jarvis assistant with streamed replies and approved actions: [Jarvis](docs/jarvis.md).

Declared configuration in Git with reviewed drift, a file editor and an audit trail: [GitOps](docs/gitops.md).

SSH access to Incus hosts for package and Incus update scans, through the optional Anvilonix Hosts runner: [Host access](docs/hosts.md).
