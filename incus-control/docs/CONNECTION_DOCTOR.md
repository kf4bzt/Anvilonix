# Connection Doctor

Open **Infrastructure → Connection Doctor**, or choose **Diagnose connection** in
an instance console. Select an optional instance, then choose **Run checks**.
A failed console prominently offers **Run Connection Doctor**, with the original
server and instance selected. Adding a server opens a setup-check offer; no probe
runs until you choose **Run checks**.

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
| Interactive console session | **Not tested** by default. An opt-in test can verify actual data/control connections and, for POSIX shells, a fixed response plus terminal resize. |

A passed HTTP check does not prove WebSocket connectivity. Server and guest
checks run independently of the browser WebSocket probe: a blocked proxy upgrade
can be localized even when Incus and the guest respond normally.

The browser cannot inspect a WebSocket handshake's exact HTTP rejection status.
An unsuccessful round trip therefore reports observed failure and likely next
steps; it does not assert that a specific proxy setting is definitively wrong.
A passed standard guest probe does not prove that an interactive data/control
WebSocket session will connect or that the guest has a serial login prompt configured.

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
instances, or open interactive consoles unless the separate full-session option is
explicitly selected. The standard guest check starts only a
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

## Optional full console-session test

Select a running instance, enable **Include a full console-session test**, choose
Automatic, Shell, or Serial console, then run checks. Standard connectivity and
instance prerequisites must pass before this temporary session is opened.

- Shell mode requires a POSIX shell and `stty`. A fixed, nonce-bound read-only
  script verifies a guest data response and the requested terminal dimensions.
  Echoed input alone cannot pass. A response without verified dimensions is a
  limited result, not a full pass.
- Serial mode opens data/control connections and sends a resize only. It sends
  **no guest input**, never forces access, and reports **Needs attention** because
  a guest round trip and login prompt were not verified.
- Dashboard session leases prevent the probe from interrupting an active
  dashboard console and prevent a new console from interrupting the probe.
  External serial sessions are protected by Incus's normal, non-forced access.
- Temporary sockets close on completion, cancellation, or timeout. The dashboard
  also attempts to cancel its own diagnostic operation. The fixed guest script
  exits on input EOF and accepts at most three probe inputs. Console probe tickets
  cannot supply arbitrary commands.
- Guest output, nonces, ticket values and operation secrets are omitted from the
  report. Windows shell-session probes are unsupported; Serial can still provide
  the limited connection check.

The optional browser session probe has a ten-second deadline; its server-side
session has a twelve-second deadline. The overall Doctor budget increases to
fifty seconds when this option is selected. The checkbox is always off when the
Doctor opens, including after a console failure or server registration.

## Automated browser regression checks

`npm run test:browser` runs Playwright against the unmodified app with a real
HTTP/WebSocket reverse proxy and disposable certificate-pinned, mutually
authenticated TLS fixtures. Incus and guest behavior are synthetic; tests never
connect to production infrastructure. Cases cover healthy connections, blocked
upgrades, certificate mismatch, unavailable agents, full shell verification,
serial limitations, active-session protection, cancellation and both entry-point
offers.

For a local setup, run `npm ci`, then `npx playwright install chromium`, and
`npm run test:browser`. Alternatively, set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to an installed Chromium binary.

GitLab's `browser:incus-control` job uses the version-pinned Playwright image
matching `@playwright/test`. Keep those versions aligned when updating. It must
pass alongside the Node suite before `image:incus-control` can publish a release.
HTML/JUnit reports and failure traces/screenshots are retained for seven days.
Artifacts contain only disposable fixture data and synthetic test credentials.
