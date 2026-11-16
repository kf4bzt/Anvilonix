# Live console logs

Open an instance in the unified workspace, expand **Diagnostics**, then select
**Boot output / live logs**. Existing Control administrator authorization is
required, consistent with the other native diagnostics tools.

- **Console output** supports a snapshot refresh and **Follow live**.
- **Pause live** disconnects while retaining the captured tail. **Resume live**
  obtains a fresh one-use ticket and opens a new connection. Output during a
  disconnected interval may be missing; the view does not claim gap-free history.
- Container startup and QEMU logs are read-only file snapshots. They support
  refresh, search and download, but cannot be followed through Control's console
  endpoint. Live console follow requires a running instance and a working console.
- Search performs literal, case-insensitive line filtering locally. Downloads
  contain all retained output, independent of the current search filter.
- The captured tail is bounded to 65,536 characters. Truncation is identified in
  the viewer. ANSI/control sequences are removed, and output is rendered as text.

Closing the workflow, pressing Escape, switching sources, refreshing the source
list, replacing the workflow, navigation, sign-out, and page exit close the live
socket. Late reads and ticket responses cannot reconnect a stale workflow.

## Transport and access

`POST /api/workspace/servers/:serverId/instances/:name/logs/follow` validates the
current administrator session, identifiers, and running state, then issues an
opaque ticket valid for 30 seconds. The browser connects to
`/workspace/logs-follow?ticket=...` on the Dashboard origin. Tickets are single-use
and bound to the Dashboard cookies and issuing origin. Control cookies and its
upstream ticket remain server-side.

The gateway checks the Control identity again before connecting and every
15 seconds. Revocation, expiry or role changes close the stream. Browser data
frames are rejected; no keystrokes, resize requests, commands or paths can be
forwarded to the guest. Viewer and operator Dashboard roles remain read-only and
cannot open this administrator-only route.

Resource limits: two active streams per session, sixteen globally, two pending
tickets per session and one hundred globally, 64 KiB upstream frames, a 1 MiB
outbound backlog, 8 MiB output per connection, and a twenty-minute lifetime.
Disconnections and limits require explicit Resume. Connection metadata is recorded
in operation history; log content and credentials are never written to that audit.
The existing native console attachment also attaches the log gateway at startup.

## Validation

```bash
npm test
npx playwright install chromium
npm run test:browser
```

Browser tests use the real Dashboard application and native workflow with a
synthetic Control service. They cover UTF-8/ANSI fragmentation, plain-text output,
search/download, bounded retention, pause/resume, source changes, interruptions,
late responses, mobile layout, navigation and session cleanup. Unit tests exercise
session/origin binding, ticket expiry/replay, identity revocation, read-only input
rejection, limits, upstream client credentials and late connection cleanup.
GitLab runs the browser suite before publishing Dashboard images.
