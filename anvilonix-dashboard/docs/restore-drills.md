# Restore drills

A restore drill proves that a backup actually recovers. It restores a recovery
point as a throw-away copy, starts the copy, checks it from inside the guest,
deletes it, and records the outcome and how long recovery took.

## Running a drill

Choose **Protection → Recovery points**, pick an S3 recovery point, then **Run
restore drill…**:

1. Choose a destination, storage pool and (on a cluster) a member.
2. Review the drill:
   - copy name (`drill-<instance>-<6 hex>`)
   - archive size
   - the devices that will be masked
   - expected listening TCP ports, pre-filled from declared service URLs that depend on the instance
   - boot deadline (60–900 s, default 300)
   Type the source instance's name to confirm.
3. Follow progress under **Protection → Restore drills**. While a drill runs, the panel refreshes every 10 seconds.

Only recovery points that qualify for an isolated restore can be drilled: a
verified, system-only S3 archive without snapshots or included volumes. The
drill uses the same isolated restore as **Restore isolated system copy…**:
- every device except the root disk is masked, including all NICs
- the copy is imported stopped, with autostart off
- the checksum is verified during import

The copy has no network, so it cannot clash with production addresses, register
in DNS or reach other services.

## What runs

| Step | What happens |
|---|---|
| Import | Backups restores the archive with the drill label `user.anvilonix.drill=<drillId>`, using the signed-in administrator's identity. The import time is measured. |
| Boot | Control starts the copy, then polls until it is `Running` or the deadline passes. |
| Checks | Control's `drill-checks` endpoint runs a fixed set of read-only commands in the guest: `uname -s`, `systemctl is-system-running`, failed units, `/proc/net/tcp{,6}` listeners and `/proc/uptime`. These checks are refused unless the instance is running, is named `drill-*`, and its UUID, drill label and device isolation all match. Checks repeat while systemd reports `starting`, until the deadline. |
| Cleanup | Always runs once a copy exists. The Dashboard re-reads the copy and deletes it only if its name, UUID and drill label still match. It then confirms the copy is gone. |

## Outcomes

- **Passed:** the copy booted, systemd reported `running`, and every expected port was listening.
- **Degraded:** the copy booted, but systemd reported `degraded` (or another non-running state), or an expected port was not listening.
- **Inconclusive:** the copy booted, but checks were unavailable. Examples: a VM without a responding agent, or a guest without systemd and with no expected ports. Only `Running` is proven.
- **Failed:** the import failed, the start failed, or the copy did not reach `Running` before the deadline.

The **recovery time** is import plus boot. The table also shows import and boot
times separately.

## When something goes wrong

- **Uncertain import (`needs-review` in Backups):** nothing is cleaned up automatically. The drill is marked *needs attention*.
- **Cleanup failed,** or the copy no longer matches the drill identity: the copy is left in place and the drill needs attention.
- **The Dashboard restarted or your sign-in ended mid-drill:** the drill is marked *needs attention* and is never replayed.

All of these copies appear under **Leftover drill copies**. That list shows
instances carrying the drill label. To delete one, type its exact name; the label
and UUID are checked again before deleting.

## Safety rules

- At most one drill runs per connection.
- Drill copies never raise Control alerts.
- Backups never lists, schedules or backs up drill copies.
- The browser cannot attach a drill ID to an ordinary recovery request.

## Where results appear

The latest finished drill (its outcome, date and recovery time) is shown:
- on each recovery point in Recovery points, replacing "Restore not verified"
- next to each workload in the topology maintenance preview
- on *needs restore* rows of the host failure simulation ("Never drilled" until a drill exists)

The Restore drills panel summarises the last 30 days.

## What a drill does not prove

A drill does not prove:
- that application data is correct
- that clients can reach the service over the network, or that DNS and external dependencies work
- how the copy behaves with real NICs, GPUs or data volumes

Declared service URLs that go through a gateway may use a different port inside
the guest. Edit the expected ports during review if so.

## Deploying

Deploy **Control and Backups before the Dashboard**:
- Control adds `POST /api/servers/:id/instances/:name/drill-checks` and skips drill copies in alerts.
- Backups accepts `drillId` and hides drill copies.

A Dashboard paired with an older Backups refuses the review with "Update the
Backups engine". Drill history is kept in `drills.json` in the Dashboard data
directory, including when `WORKSPACE_STORE=sqlite` is set; back it up with the
other workspace data.

Code:
- Dashboard: `lib/restoreDrills.js`, `public/workspace/drills-ui.js`, the drill dialog in `native-ui.js`.
- Control: `lib/drillChecks.js`.
- Backups: `routes/workspaceRecovery.js` and `lib/incusClient.js`.

Tests:
- Dashboard: `test/restore-drills.test.js`, `browser-tests/restore-drills.spec.mjs`.
- Control: `test/drill-checks.test.js`.
- Backups: `test/workspaceRecovery.test.js`, `test/incusClient.test.js`.
