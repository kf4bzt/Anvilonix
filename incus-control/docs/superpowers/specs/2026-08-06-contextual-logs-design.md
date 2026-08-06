# Contextual Logs — Design Spec

## Problem

The existing Logs dialog (`public/index.html`'s `#logs-dialog`, driven by `public/app.js`'s `openLogs`/`loadLogs`) presents one flat `<select>` dropdown populated from `GET /api/servers/:serverId/instances/:name/logs`, which lists Incus's raw log file names (`lxc.log`, `qemu.log`, `qemu.early.log`, `qemu.qmp.log`, ...) plus `console` plus any matching `/var/log/*` files, with no indication of what each source means or which one matters for a given instance type. A user troubleshooting a container that failed to start has to already know that `lxc.log` is the relevant file.

## Goal

Replace the flat dropdown with a small, fixed, per-instance-type set of labeled tabs, so the log that actually explains a startup failure is one click (or, in the common case, the default view) away — for LXC containers, VMs, and OCI/Docker workloads alike. This must keep working when the instance is Stopped or in Error state, since that's when the log is most needed.

## Findings from live verification (real 3-node "Incus Cluster")

Tested against real running/stopped instances through a throwaway admin account:

- LXC container (running): `GET /logs` → `{"sources":["console","lxc.log"]}`
- LXC container (stopped): same sources, still returns `200` (empty content, not an error)
- VM (stopped): `GET /logs` → `{"sources":["console","qemu.early.log","qemu.log","qemu.qmp.log"]}`, and `GET /logs/console` returned real UEFI/boot output despite the VM being stopped

No OCI instance existed on the cluster to test directly. OCI workloads in this app are still Incus `type: 'container'` instances — the app already derives an `oci` category client-side (`lib/instanceView.js`'s `projectInstance`) from `config['image.type'] === 'oci'`. Since the OCI application runs as PID 1 in the container, its stdout/stderr lands in the same `console` buffer Incus exposes for any container — there is no separate stdout vs. stderr split at the Incus API level.

## Scope decisions (from brainstorming)

- **Server-side labeling**: the `/logs` endpoint itself returns `{ category, tabs: [{ source, label }] }` rather than bare source-name strings, so the LXC/VM/OCI → tab mapping lives in one place (server), not duplicated/guessed in the client.
- **Drop `/var/log/*` browsing and the "extra sources" catch-all entirely.** These were only ever surfaced through the dropdown this feature replaces; no other consumer uses them. Removing them is a scope-reducing cleanup, not a separate task.
- **OCI gets one tab**: "Console (stdout/stderr)", backed by the `console` source. A literal separate stdout/stderr split isn't implementable — Incus doesn't expose one — so a single accurately-labeled tab is used instead of two tabs that would always show identical content.
- **VMs get two tabs**, not just `qemu.log`: `qemu.log` ("Hardware") for hypervisor-level failures, and `console` ("Boot output") for guest-OS boot failures — both are real, distinct VM failure modes, confirmed live (the VM's console tab had genuine UEFI boot text).
- **Default tab is status-aware**: Stopped/Error instances default to the failure-diagnosis tab (`lxc.log` "Startup" for containers, `qemu.log` "Hardware" for VMs); Running instances default to the console/output tab. OCI always opens on its single tab (no choice to make).

## Tab mapping

| Category | Tabs (in order) | Default when Stopped/Error | Default when Running |
|---|---|---|---|
| container (LXC) | `console` → "Console output", `lxc.log` → "Startup" | `lxc.log` | `console` |
| vm | `console` → "Boot output", `qemu.log` → "Hardware" | `qemu.log` | `console` |
| oci | `console` → "Console (stdout/stderr)" | `console` (only option) | `console` (only option) |

A raw-file-backed tab (`lxc.log`, `qemu.log`) is included only if Incus's `listLogs` call actually reports that file for the instance (mirrors today's defensive behavior — a brand-new instance that's never started may not have generated the file yet). The `console` tab is always offered for every category; Incus's console endpoint returns `200` with empty content rather than erroring when there's nothing buffered, confirmed live for a stopped instance.

## Architecture

**Shared category helper.** The category derivation (`type === 'virtual-machine' ? 'vm' : (config['image.type'] === 'oci' ? 'oci' : 'container')`) currently lives only in `lib/instanceView.js`'s `projectInstance`. Extract it into `lib/instanceCategory.js` exporting `instanceCategory(inst)`, used by both `projectInstance` (unchanged behavior) and the new `/logs` endpoint (new consumer) — avoids a second copy of the same three-way branch drifting out of sync.

**Backend — `routes/instances.js`:**
- `GET /api/servers/:serverId/instances/:name/logs`: now fetches the instance (`c.getInstance(name)`) in addition to `c.listLogs(name)`, computes `category` via `instanceCategory`, builds the tab list per the mapping table above (filtering the raw-file tab by presence in `listLogs`'s result), and returns `{ category, tabs }`. The existing `/var/log` directory listing (`c.listInstanceDirectory`) and its `VAR_LOG_SOURCE_PREFIX`/`VAR_LOG_FILE_RE`/`TEXT_LOG_RE` support are deleted.
- `GET /api/servers/:serverId/instances/:name/logs/:source`: unchanged for `console` and raw-file sources (still validated by the existing `LOG_SOURCE_RE`); the `varlog:`-prefixed branch is deleted since nothing can request it anymore.

**Frontend — `public/index.html` + `public/app.js`:** the `<select id="logs-source">` element is replaced with a small tab-button row (a `<div id="logs-tabs">` populated with one button per entry in the `tabs` array returned by the new endpoint shape). `openLogs(name)` fetches `{ category, tabs }` (instead of `{ sources }`), renders the tab buttons, and selects the default tab using the instance's already-known `status` (Stopped/Error vs. Running) per the table above. Clicking a tab behaves like the old `changeLogSource()` — stops any active Follow, resets console accumulation if leaving/entering the console tab, and loads that tab's content via the unchanged `GET /logs/:source`. "Follow (live)" stays visible only when the active tab's `source === 'console'` — same rule as today, just keyed off the active tab object instead of the select's value.

## Error handling

No new error paths: `GET /logs` can still fail with a 404/500 the same way it does today if the instance or server lookup fails (existing `clientFor` handling); the tab-building step only reads already-fetched instance/listLogs data, no additional external calls beyond the one new `getInstance` call. `GET /logs/:source` error handling is unchanged.

## Testing

- Unit tests for `instanceCategory(inst)`: container, vm, oci (via `config['image.type']`), and the existing `projectInstance` tests continue passing unmodified (regression proof the extraction didn't change behavior).
- Unit tests for the `/logs` endpoint's tab-building: container/vm/oci × (raw file present / absent) × (this doesn't depend on status — status only affects the frontend's default choice, not what the server returns).
- Frontend tests for tab rendering and the status-aware default selection (Stopped/Error → failure tab, Running → console tab, OCI → single tab regardless of status).
- Live verification on the real cluster (as already done for this design's research) confirming an LXC container's two tabs and a VM's two tabs both fetch real content in both Running and Stopped states. No OCI instance is available on this cluster to live-verify against — same limitation noted, not a blocker.
