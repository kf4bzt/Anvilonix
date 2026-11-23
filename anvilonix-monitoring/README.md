# Anvilonix Monitoring

A standalone, read-only live dashboard for Incus Control. Displays nodes, all projects,
system containers, virtual machines, and OCI containers managed directly by Incus.
No time-series database, historical charts, notifications, or nested Docker discovery.
Node.js 20.6+ and no npm dependencies are required. Python 3 is needed only for the optional host collector.

## Local preview

```sh
npm run demo
```

Open http://127.0.0.1:8090. Demo data is synthetic and prominently labeled. Demo mode
always binds to loopback and never connects to the control panel.

## Connect to Incus Control

1. The companion integration in Incus Control adds a single endpoint:
   `GET /api/integrations/monitoring/v1/snapshot`. It uses its own bearer token,
   accepts no mutations, and exposes no Incus addresses, certificates, or secrets.
2. Generate a token with `openssl rand -hex 32`. Set `MONITORING_TOKEN` to the same
   value in both applications' `.env` files. The panel integration is disabled until
   a token of at least 32 characters is supplied. Rebuild/recreate the panel to load
   the integration code and environment. Existing panel session authentication is unchanged.
3. Copy `.env.example` to `.env`. Set `INCUS_CONTROL_URL` to the panel's origin,
   `MONITOR_USERNAME`, and a separate `MONITOR_PASSWORD` of at least 16 characters.
   For native development use `http://127.0.0.1:8080` if the panel runs locally.
4. Native: `npm start`. Docker: `docker compose up -d` (see [Install with Docker](#install-with-docker)).
   Compose joins the external `anvilonix-net` network and connects to `http://incus-control:8080`.
5. Open http://127.0.0.1:8090 and use the configured dashboard login. To serve remotely,
   put it behind an HTTPS reverse proxy. The supplied Compose mapping is loopback-only;
   do not send Basic Auth credentials over untrusted HTTP networks. For a self-signed
   panel CA, mount the CA and use `NODE_EXTRA_CA_CERTS`; TLS verification stays enabled.

The dashboard login is independent of the panel. Tokens stay on the monitoring backend,
never in browser JavaScript. `/healthz` is an unauthenticated process-liveness check;
authenticated `/api/snapshot` includes collection health and last successful timestamps.
Polling defaults to 15 seconds (10–300 configurable); the panel caches for 10 seconds
and coalesces concurrent reads. No fleet collection runs unless monitoring requests it.

## Install with Docker

Needs Docker Engine with the Compose plugin.

```bash
docker network create anvilonix-net  # once per host; shared by the Anvilonix apps
cp .env.example .env                 # then set MONITORING_TOKEN and the MONITOR_* login
docker compose up -d
```

This runs the published image `registry.timsseclab.com/kf4bzt/homelab/anvilonix-monitoring`, at the version pinned in
`docker-compose.yml`. To run another version, set `IMAGE_TAG` in `.env`; to upgrade,
`docker compose pull && docker compose up -d`. It listens on port 8090 (`PUBLISH_PORT`), bound to `127.0.0.1` by default; set
`PUBLISH_ADDRESS=0.0.0.0` when your reverse proxy runs on another host.

Its only data is the measurement history, in the `monitoring-data` volume (see
[History](#history)). The container runs as uid 10001, like the other Anvilonix images;
files you mount into it (host agents, service checks) must be readable by that user.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

## Install on bare metal

Runs from systemd as a transient unprivileged user (`DynamicUser`), with the code read-only
in `/opt/anvilonix-monitoring` and settings in `/etc/anvilonix-monitoring`. It keeps no
data and has no dependencies to install. Needs Node.js 20 or newer at `/usr/bin/node` (the
distribution package is fine), `git`, `openssl`, and Incus Control with the same
`MONITORING_TOKEN` (see [Connect to Incus Control](#connect-to-incus-control)). Run as root:

```bash
# 1. Code (a release tag; bare metal needs 0.1.3 or later; service checks need 0.1.4).
git clone --depth 1 --branch anvilonix-monitoring-v0.1.5 \
  https://gitlab.timsseclab.com/kf4bzt/homelab.git /root/homelab-src
install -d -m 0755 /opt/anvilonix-monitoring
cp -a /root/homelab-src/anvilonix-monitoring/{package.json,*.js,public,systemd} /opt/anvilonix-monitoring/
rm -rf /root/homelab-src
chown -R root:root /opt/anvilonix-monitoring && chmod -R a+rX,go-w /opt/anvilonix-monitoring

# 2. Settings. Set INCUS_CONTROL_URL, and MONITORING_TOKEN to Incus Control's value.
install -d -m 0755 /etc/anvilonix-monitoring
install -m 0600 /dev/null /etc/anvilonix-monitoring/anvilonix-monitoring.env
printf '%s=%s\n' HOST 0.0.0.0 PORT 8090 INCUS_CONTROL_URL http://127.0.0.1:8080 \
  MONITORING_TOKEN replace-with-incus-control-monitoring-token \
  MONITOR_USERNAME admin MONITOR_PASSWORD "$(openssl rand -hex 16)" \
  > /etc/anvilonix-monitoring/anvilonix-monitoring.env
grep ^MONITOR_PASSWORD= /etc/anvilonix-monitoring/anvilonix-monitoring.env   # the dashboard login
# Host collectors and workspace sign-in are optional; copy those settings from .env.example.

# 3. Start it.
install -m 0644 /opt/anvilonix-monitoring/systemd/anvilonix-monitoring.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now anvilonix-monitoring
sleep 3; curl -fsS http://127.0.0.1:8090/healthz
```

Then sign in at `http://<host>:8090` with `MONITOR_USERNAME` and `MONITOR_PASSWORD`; serve it
to other machines through an HTTPS reverse proxy, as with Docker. Logs go to the journal
(`journalctl -u anvilonix-monitoring`). For host collectors, use `HOST_AGENTS_JSON` in the
env file, or `HOST_AGENTS_FILE` pointing at a world-readable JSON file (it holds no tokens;
`tokenEnv` names a variable in the env file).

**Upgrade:** `systemctl stop anvilonix-monitoring`, replace `/opt/anvilonix-monitoring` with
the new release (step 1), then `systemctl start anvilonix-monitoring`. There is no data to
back up; keep `/etc/anvilonix-monitoring`.

**Moving from Docker:** put the `.env` settings in `anvilonix-monitoring.env`, with
`INCUS_CONTROL_URL` pointing at an address this host can reach (not the `incus-control`
container name).

## Whole-node CPU and host filesystems

Incus hardware resources report CPU capacity, not whole-host utilization. The included
Linux host collector reads `/proc/stat` and explicitly configured filesystem paths.
It needs no root privileges, Docker socket, Incus credentials, or command execution.
Without it, the dashboard still shows node RAM, storage pools, workload usage, and
allocations, with host CPU correctly labeled "Host collector not configured".

For each node:

1. Install `agent/host_agent.py` at `/opt/anvilonix-monitoring/host_agent.py` and
   `agent/anvilonix-host-agent-tls.service` as
   `/etc/systemd/system/anvilonix-host-agent.service`. That unit runs the agent as the
   system user `anvilonix-host-agent` (create it with `useradd --system --user-group
   --no-create-home --shell /usr/sbin/nologin anvilonix-host-agent`), so it can read a
   group-readable key. (`agent/anvilonix-host-agent.service` is the older plain-HTTP
   unit, with a dynamic user that cannot read the key.)
2. Create a certificate for the node's address in `/etc/anvilonix-host-agent/`
   (directory `root:anvilonix-host-agent` 0750, `server.crt` and `server.key` 0640), for
   example `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 825
   -subj /CN=<host> -addext "subjectAltName=IP:<address>,DNS:<host>" -keyout server.key
   -out server.crt`. Then create `/etc/anvilonix-host-agent.env` with mode 0600 containing:

   ```ini
   HOST_AGENT_TOKEN=<a separately generated token of at least 32 characters>
   HOST_AGENT_BIND=<the node's private management IP>
   HOST_AGENT_PORT=9108
   HOST_AGENT_TLS_CERT=/etc/anvilonix-host-agent/server.crt
   HOST_AGENT_TLS_KEY=/etc/anvilonix-host-agent/server.key
   HOST_FILESYSTEMS='["/", "/var/lib/incus"]'
   HOST_AGENT_ALLOWED_IPS=<optional: comma-separated single IPs and/or CIDR networks>
   ```

   Without `HOST_AGENT_TLS_CERT` and `HOST_AGENT_TLS_KEY` the agent serves plain HTTP.
   If you set `HOST_AGENT_ALLOWED_IPS`, include the node's own address, or
   `agent/check-local.py` (which connects from the node) is refused.

   `HOST_AGENT_ALLOWED_IPS` is optional defense-in-depth on top of the bearer token --
   e.g. `192.168.1.136,192.168.1.0/24` accepts a mix of exact addresses and subnets.
   Leave it unset for no network-level restriction (the token remains the only gate).
   If the monitoring service runs in a Docker container, agents see the Docker host's
   address, not the container's -- list the host's IP (or rely on the token alone).

   Use actual mountpoints of interest. Overlapping paths can describe the same filesystem
   and are intentionally never summed. Restrict port 9108 to the monitoring service on
   the management network, or use a TLS proxy for transport across untrusted networks.
3. Run `systemctl daemon-reload` and `systemctl enable --now anvilonix-host-agent`, then
   `python3 agent/check-local.py` on the node to confirm the authenticated TLS endpoint.
4. Open the dashboard's **View node** details and copy its node ID. Copy
   `host-agents.example.json` to `host-agents.json` and configure one entry per node.
   Each entry's `tokenEnv` names an environment variable in the monitoring service.
   A separate variable/token can be used per node.
5. Set `HOST_AGENTS_FILE` and token variables in the monitor's `.env`; for Docker,
   enable the commented volume mount in Compose. Alternatively put the JSON array
   inline in `HOST_AGENTS_JSON`, which needs no mount. Restart the monitoring service.

   An entry may also set `fingerprint` (the SHA-256 of the collector's TLS
   certificate, 64 hex characters; requires an `https://` URL) to pin the
   collector's certificate, and `hostname` to reject samples from any other host.

Host CPU appears after two successful samples. The agent has no installation or
deployment side effects until you explicitly install/start it on a node.

## Service checks and alerts

Monitoring can also check HTTP endpoints the fleet depends on but Incus Control
doesn't report, such as the S3 server that backups write to. Each check runs
every `POLL_SECONDS`, separately from the Incus Control poll, and its result is
shown under **Services**.

```bash
SERVICE_CHECKS_JSON=[{"name":"RustFS","url":"http://192.168.1.165:30292/health","expectJson":{"status":"ok"}}]
```

Each entry has a `name`, a `url` (http or https, with no credentials or query),
an optional `expectJson` (fields the JSON response must contain, compared
exactly) and an optional `timeoutSeconds` (1–60, default 10). A check passes on
HTTP 2xx; redirects count as failures. Use `SERVICE_CHECKS_FILE` to point at a
file instead, up to 50 entries.

A service is **down** after two failed checks in a row, so a single blip
alerts nobody. One alert goes out when it goes down and one when it recovers.

By default the alert goes to Incus Control, which delivers it through the alert
destination set in the Dashboard (**Monitoring → Alert rules → Notifications**:
ntfy, Slack, Discord or a generic webhook), so service alerts and Control's own
alerts arrive in the same place. Service-down alerts are critical. Nothing is
sent while no destination is configured. This needs Incus Control 0.2.0-alpha.65
or later and uses the same `MONITORING_TOKEN`.

To send service alerts somewhere else instead, set `NOTIFY_URL`:

| Setting | |
|---|---|
| `NOTIFY_URL` | An ntfy topic URL (`https://ntfy.sh/my-topic`, or `https://your-server/my-topic`), or any URL for `generic` |
| `NOTIFY_FLAVOR` | `ntfy` (default) or `generic` (a JSON body with `event`, `service`, `url`, `error`, `since`, `ts`) |
| `NOTIFY_TOKEN` | Optional; sent as `Authorization: Bearer <token>` (an ntfy access token is `tk_…`) |

A failed alert is logged (`service-alert-failed`) and the check keeps running.

Each check result is also recorded in the [history](#history) (`service:<name>:up`, 1 or
0, and `service:<name>:latency` for passing checks), and each outage is recorded as an
incident (start, end, first error) in `incidents.json` beside the history file, kept for
90 days. `GET /api/services/status` (signed in) returns each service's state, uptime over
24 hours, 7 days and 30 days (the share of checks that passed), its 24-hour average
response time, and the incidents of the last 30 days. The Dashboard shows these on its
Monitoring page and on its shareable status page.

## Certificate expiry

Every 6 hours (and a minute after start), Monitoring connects to each HTTPS service check's
host, and to any extra hosts you list, and reads the certificate it presents: when it
expires, who issued it, whether it is trusted and whether it matches the name. It only
completes the TLS handshake; nothing else is sent.

```bash
# Reverse-proxy routes and other HTTPS hosts without a service check:
CERTIFICATE_CHECKS_JSON=["git.example.com","nas.example.com:8443",{"name":"Router","host":"192.168.1.1"}]
```

Entries are `host`, `host:port` (443 by default) or `{"name","host","port"}`, up to 100;
`CERTIFICATE_CHECKS_FILE` points at a file instead. A host already covered by a service
check is checked once.

Alerts follow the **Certificate expiring** rule in the Dashboard (**Monitoring → Alert
rules**, 14 days by default): a warning when a certificate is within that many days of
expiry, a critical alert within 3 days or once expired, and a resolved message when it is
renewed. Each is sent once; which certificates are alerting is saved in
`certificates.json` beside the history file, so a restart does not send them again. A host
that cannot be reached keeps its alert state (its service check reports the outage).
Alerts go through Incus Control and need 0.2.0-alpha.71 or later; with an older Control
the certificates are still checked and shown.

A self-signed certificate (such as Incus's own on port 8443) is checked for expiry like any
other and shown as not trusted; that alone raises no alert.

`GET /api/certificates` (signed in) returns each certificate with its expiry, days left,
level (`ok`, `warning`, `critical` or `error`), issuer, trust and name match, and the
time of the last and next check. `GET /api/services/status` includes the same list. The
Dashboard shows them on its Monitoring page and in the weekly report.

## History

Each new sample adds to the history: 1-minute points kept for 24 hours and 15-minute
points kept for 30 days. Each point holds the **average** and the **peak** of the samples
in it. Recorded per resource:

| Series | Unit |
|---|---|
| `node:<id>:cpu`, `node:<id>:memory` | host CPU %, memory used % of total |
| `workload:<id>:cpu`, `workload:<id>:memory` | CPU cores consumed, memory used in MiB (running workloads only) |
| `pool:<id>:used` | storage used % of capacity |

`GET /api/history?series=<key>&series=<key>&range=1h|24h|7d|30d` (signed in, at most 8
series) returns `{range, series: {<key>: {unit, step, points: [[bucketStart, average, peak], …]}}}`.
The Dashboard draws these as charts in the instance panel and in Monitoring's node,
workload and pool details.

History is saved to `HISTORY_FILE` (default `data/history.json`, `/app/data/history.json` in
Docker) every 5 minutes and on shutdown, so an upgrade or restart loses at most a few
minutes. Gaps (Monitoring stopped, a workload stopped) are kept as gaps. Set
`HISTORY_FILE=` (empty) to keep history in memory only. If the file cannot be written, a
`history-save-failed` warning is logged once and history continues in memory. With about
100 workloads the file is a few MB. Demo mode never saves history.

## Insights

`GET /api/insights` (signed in) returns what Monitoring works out from the history; the
Dashboard shows it on the Monitoring page and in each instance's overview.

- **Capacity forecasts:** for each storage pool and each running instance whose root disk
  has a size, a straight-line fit over the last 7 days of 15-minute averages gives the
  growth per day and the days until 100%. A forecast needs at least a day of history;
  flat or shrinking use (under 0.05 points a day) has no date.
- **Right-sizing:** after 7 days of history, a memory limit is suggested lower when the
  30-day peak stayed under 40% of it (new limit: 1.5 × the peak, rounded up to 256 MiB,
  only when it saves at least 512 MiB), and higher when the instance reached 95% of it in
  three or more 15-minute periods (1.5 × the limit). A CPU limit of 2 or more is suggested
  lower when the peak stayed at or under a quarter of it, and higher when the average was
  over 90% of it in three or more periods. Nothing is changed automatically: the
  Dashboard's **Review change** opens the instance resources form pre-filled.
- **Sustained usage:** a running instance using at least the rule's share of its CPU or
  memory limit for the rule's minutes raises a warning, resolved when it drops below.
  Instances without a limit are not checked.

Thresholds are Incus Control alert rules (Dashboard → Monitoring → Alert rules: *Instance
CPU sustained*, default 90% for 15 minutes; *Instance memory sustained*, 95% for 10
minutes; *Disk or pool forecast to fill*, 14 days). Monitoring reads them every 5 minutes
and reports alerts to Control, which sends them to the Notifications destination with its
minimum severity. A forecast within 3 days is critical; a forecast alert resolves once the
forecast is beyond 1.25 times the rule's days. This needs Incus Control 0.2.0-alpha.66 or
later; with an older Control the insights still show but no alerts are sent. After a
Monitoring restart, an ongoing condition is reported again once it meets the rule.

## Maintenance windows

Monitoring reads maintenance windows from Incus Control every minute (needs
0.2.0-alpha.69). While a window covers a service (or the whole lab), its failed checks do
not count toward uptime, an outage that starts is recorded as planned
(`maintenance: true`), and Control does not send its alerts. `/api/services/status`
includes each service's `maintenance` and the active and upcoming windows.

## Measurement semantics

- CPU consumption is the delta of Incus cumulative CPU nanoseconds divided by elapsed
  seconds. One fully occupied thread equals 1 CPU core consumed. First samples, resets,
  migrations, and gaps over two minutes show unavailable until a valid pair exists.
- CPU limits may be a CPU count or a pin set. The UI preserves raw limits and CPU allowance
  in workload details. Percentage compares usage to assigned CPUs; it is not a hard-quota
  calculation for `limits.cpu.allowance`.
- Memory and CPU allocations include inherited profiles and stopped workloads. They are
  configured limits, not reserved resources. Missing limits are shared/unset, never zero.
  Percentage memory limits resolve against their assigned node's RAM.
- Root disk usage is the Incus backend footprint, not necessarily guest filesystem
  occupancy (especially for sparse VM disks). It can be unavailable for some drivers.
  The root disk device is identified by `path=/`, regardless of device name. Custom
  volumes, images, snapshots, and other data are reflected in pool use, not attributed
  incorrectly to a workload. Host filesystem availability is in **View node** details.
- Shared Ceph/CephFS/LINSTOR/TrueNAS pools are collected once per cluster. Pool capacities
  are never summed into a misleading fleet disk total because pools can share backing
  storage. Duplicate cluster registry entries are consolidated by membership URLs.
- All projects are requested explicitly; no default-project-only fallback is used.
  Failed discovery and partial reads are visible. Unavailable measurements use `null`.
  An inaccessible VM agent or missing state never becomes fabricated zero utilization.
- On connection failure the last successful snapshot remains visible with a stale-data
  banner. All samples are in memory; restarting clears the CPU baseline.

## Validation

```sh
npm test
python3 -m unittest discover -s agent -p 'test_*.py'
```

The panel integration tests are in `incus-control/test/live-monitoring.test.js`.
Sources: [Incus resources API](https://linuxcontainers.org/incus/docs/main/rest-api-spec/),
[instance options](https://linuxcontainers.org/incus/docs/main/reference/instance_options/),
and [metrics](https://linuxcontainers.org/incus/docs/main/metrics/).
