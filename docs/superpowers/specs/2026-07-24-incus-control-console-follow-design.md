# Incus Control — Live Console Follow (Log Tailing)

**Date:** 2026-07-24
**Status:** Approved

## Goal

Stream an instance's live console output (PID 1 / app stdout — e.g. uptime-kuma's log lines)
to the browser in real time, as a "Follow" mode in the existing Logs dialog. This is the
phase-2 companion to the retrospective log viewer (:v26/:v27).

## Background (verified against the live server)

- The existing "Console" button is an interactive **exec** shell (`POST /exec`) on a separate
  tty — it does NOT show the app's console output.
- The instance's real **console device** is attached via `POST /1.0/instances/{name}/console`
  with body `{ width, height, type: 'console' }` → returns an async operation whose
  `metadata.metadata.fds` is `{ "0": <secret>, "control": <secret> }` (verified) — the same
  WebSocket-fds shape as `/exec`. Connecting to
  `wss://…/operations/{op}/websocket?secret={fds['0']}` streams the live console output.
- Incus's `GET /console` (the retrospective view) drains on read; this WS attach is the
  proper way to watch continuous output.

We reuse the proven Phase-2 bridge (`lib/incusExec.js:bridgeConsole` — careful WS error-
listener handling, 4 prior bugs fixed) and the single-use ticket store (`lib/wsTickets.js`).

## Scope

**In:** an operator-gated ticket route + a WS attach handler that bridges the browser to the
Incus console device (read-only stream), and a **Follow / Stop** control in the Logs dialog
that appends live output to the log panel.

**Out (YAGNI):** sending keystrokes to the console (read-only — the exec Console covers
interactive use); an xterm terminal for follow mode (append cleaned text to the existing
`<pre>`, consistent with the snapshot view); multiple concurrent follows per instance.

## Design

### Backend

**`lib/incusExec.js`** — parameterize `bridgeConsole` to accept the start request, defaulting
to exec so existing callers are unchanged:

```js
export async function bridgeConsole({ request, wsUrl, creds, fingerprint, name, command, browserWs, startPath, startBody }) {
  // …
  const path = startPath || `/1.0/instances/${encodeURIComponent(name)}/exec`;
  const body = startBody || buildExecRequest({ command });
  start = await request({ method: 'POST', path, body });
  // … (unchanged fds/WS bridge + error handling)
}
```

**`lib/logFollowWs.js`** (new) — `attachLogFollow(server, { tickets, getServerStore, loadCreds,
path = '/logs-follow' })`, mirroring `lib/consoleWs.js` but bridging to the console device:

- On `upgrade` for `path`, consume the ticket → `bound`; else `socket.destroy()`.
- On connection: attach a `browserWs` `'error'` listener **before any await**; resolve the
  server entry + creds; build the pinning transport + `wsUrl`; call `bridgeConsole` with
  `startPath: '/1.0/instances/${enc(name)}/console'`,
  `startBody: { width: 80, height: 25, type: 'console' }`. Read-only: the browser sends
  nothing, so no input reaches the console.

**`routes/console.js`** — add to `consoleRoutes` (already has `tickets` + `getServerStore`):

```js
router.post('/api/servers/:serverId/instances/:name/logs/follow', operator, asyncHandler(async (req, res) => {
  const server = await getServerStore().get(req.params.serverId);
  if (!server) return res.status(404).json({ error: 'unknown server' });
  const ticket = tickets.issue({ serverId: req.params.serverId, name: req.params.name });
  res.json({ ticket });
}));
```

(POST — the instances.js `GET …/logs/:source` route is a different method, no collision.)

**`server.js`** — after `attachConsole(...)`, add
`attachLogFollow(server, { tickets: app.locals.consoleTickets, getServerStore: () => app.locals.serverStore, loadCreds: makeCredsLoader({ getConfig: app.locals.getConfig }) });`
(multiple `upgrade` listeners coexist — each ignores non-matching paths).

### Frontend

**Logs dialog** — add a **Follow (live)** button (`#logs-follow-btn`) in the header, shown
only when source = `console`.

**`app.js`:**
- State `let logsWs = null, followConnecting = false;` (alongside `logsAccum`).
- `toggleFollow()`: if `logsWs` → `stopFollow()`; else guard `followConnecting`, POST
  `…/logs/follow` for a ticket, and **after the await guard `if (!$('#logs-dialog').open) return;`**
  (dialog may have closed during the await). Open
  `new WebSocket('${wss|ws}://${location.host}/logs-follow?ticket=…')`, `binaryType='arraybuffer'`,
  set button to `Stop`. On `message`: append `cleanLog(TextDecoder().decode(bytes))` to
  `logsAccum`, render, auto-scroll (guard `logsWs === ws` to drop stale sockets). On
  `close`: if current, null `logsWs` + reset button.
- `stopFollow()`: close `logsWs` (guarded), null it, reset the button label.
- `changeLogSource()` calls `stopFollow()` first; `loadLogs()` toggles
  `#logs-follow-btn` hidden unless source = `console`.
- Cleanup: `$('#logs-dialog').addEventListener('close', stopFollow)` — covers the Close
  button and Escape (per the WS-cleanup lesson from the exec console).

### Error handling

Ticket route: 404 unknown server, 403 non-operator. WS: invalid/expired ticket →
`socket.destroy()`; server/cred/attach errors → `browserWs.close(1011, msg)`. The bridge's
existing listeners prevent a zero-listener `ws` error from crashing the process. Frontend
surfaces a ticket-fetch failure via `alert`; a dropped socket resets the button.

### Testing

- `test/console-api.test.js` — the follow route issues a ticket bound to `{serverId, name}`;
  viewer → 403; unknown server → 404 (mirrors the existing console-ticket test).
- `test/incusExec.test.js` / full suite — `buildExecRequest` unchanged; existing exec-console
  path still green (bridge default preserves exec).
- `test/static.test.js` — assert `id="logs-follow-btn"`.
- Live: on a running instance, open Logs → Console → **Follow**, and confirm live console
  output streams in; **Stop** and Close tear the socket down; a viewer has no Logs button.

## Deployment

Ships as image `:v28` via the established flow (podman build/push, bump
`k8s/incus-control/deployment.yaml`, push `main`, ArgoCD sync, rollout + live-verify).
