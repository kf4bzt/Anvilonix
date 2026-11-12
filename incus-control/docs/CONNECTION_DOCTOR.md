# Connection Doctor

Open **Infrastructure → Connection Doctor**, or choose **Diagnose connection** in
an instance console. Select an optional instance, then choose **Run checks**.
Operators and administrators can run diagnostics. Viewer accounts cannot issue
probe tickets or execute guest probes.

## What the checks establish

| Check | Evidence collected |
|---|---|
| Browser → dashboard HTTP | The signed-in browser can obtain a short-lived, single-use probe ticket. |
| Browser → proxy → dashboard | A matching nonce makes a complete round trip through the real `/console` WebSocket upgrade path used by this browser. |
| Dashboard → Incus API | The configured, certificate-pinned Incus client can read server information. |
| Incus authorization | Incus reports the client as trusted, or a protected selected-instance read succeeds. Missing trust metadata alone is not a pass. |
| Instance availability | The requested instance identity matches and its state is running. |
| Guest execution | A fixed read-only shell command returns an exact marker. The probe uses `/bin/sh`, or `cmd.exe` when image metadata identifies Windows. It never accepts a caller-supplied command. |
| Interactive console session | Always **Not tested**. The Doctor does not attach to or take over a guest console. |

A passed HTTP check does not prove WebSocket connectivity. Server and guest
checks run independently of the browser WebSocket probe: a blocked proxy upgrade
can be localized even when Incus and the guest respond normally.

The browser cannot inspect a WebSocket handshake's exact HTTP rejection status.
An unsuccessful round trip therefore reports observed failure and likely next
steps; it does not assert that a specific proxy setting is definitively wrong.
A passed guest probe does not prove that an interactive data/control WebSocket
session will connect or that the guest has a serial login prompt configured.

## Results and reports

- **Passed**: the stated check collected positive evidence.
- **Failed**: the check failed or exceeded its deadline; review its next action.
- **Needs attention**: the result is inconclusive or requires a prerequisite.
- **Not tested**: the step was omitted or blocked by a prerequisite. It is never
  counted as a successful connection.

Each run is timestamped. Changing the selected instance clears stale results.
**Copy redacted report** omits target names, addresses, credentials, tickets,
raw errors, and guest output. If clipboard access is unavailable, expand the
report and copy its text manually. Treat diagnostic reports as operational data.

## Execution boundaries

Checks do not change infrastructure settings, restart services, start stopped
instances, or open interactive consoles. The optional guest check starts only a
fixed read-only process in the selected running instance. An identity mismatch
prevents guest execution. Missing shells are reported separately from known
agent-unavailable errors; a failed shell command alone does not prove a missing
VM agent.

Backend stages have eight-second deadlines. A timed-out upstream operation may
still be winding down, so another check for the same target is refused until it
settles. Closing the dialog cancels browser work; an already-started backend
probe may finish. Browser WebSocket probes time out after five seconds, and the
server closes unused diagnostic sockets after seven seconds.

## Nginx Proxy Manager

If HTTP and server checks pass but the browser WebSocket check fails, edit the
proxy host for the dashboard, enable **Websockets Support**, and **save**. Verify
that Custom Locations and Advanced configuration preserve the `/console` path,
query string, `Upgrade` and `Connection` headers, and HTTP/1.1 upstream handling.
Then rerun the Doctor through the public URL. A successful direct-address test
alone does not validate the public proxy path.
