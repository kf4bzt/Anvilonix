# Incus Control — Phase 2: Web Console (interactive exec) Design Spec

**Date:** 2026-07-23
**Status:** Approved design → ready for implementation plan
**App:** `incus-control/` (Phase 2 of the original design; current image `:v8`)
**Base:** `docs/superpowers/specs/2026-07-22-incus-control-panel-design.md` (Phase 2)

## Context

Phase 1 shipped instance lifecycle; the original spec's Phase 2 is an interactive **web console**. A browser can't reach Incus directly (no client cert in the browser, self-signed cert), so the backend acts as a **WebSocket proxy** between an xterm.js terminal and Incus's exec API over mTLS.

**Validated against the live server (Incus 7.0.1):** `POST /1.0/instances/<n>/exec` with `wait-for-websocket:true, interactive:true` returns an async operation whose `metadata.metadata.fds` is `{ "0": <secret>, "control": <secret> }`; connecting `wss://<host>:8443/1.0/operations/<uuid>/websocket?secret=<secret>` with the mTLS client cert streams the PTY, and the server cert **fingerprint pins on the WS `upgrade` event**. A `sh -c 'exec bash || exec sh'` command yields a bash prompt. Exec **requires a running instance** (and a moment after boot); the console is only offered on already-running instances.

## Goals

- A **Console** button on each *running* instance (containers and VMs) — **operator+** — opening an xterm.js terminal.
- Interactive shell (`bash`, falling back to `sh`), with window-resize support.
- Reuse the mTLS + fingerprint-pin trust already in place.

## Non-Goals

- No VM serial/VGA console (exec only; a VM without the incus-agent gets a clear error).
- No session recording, sharing, or multiplexing; one session per modal.
- No file upload/download through the console.

## Architecture

```
browser xterm.js  ⟷ ws (single-use ticket)  ⟷  incus-control backend  ⟷ wss + mTLS + pin  ⟷  Incus exec operation
```

### Backend

**`lib/wsTickets.js`** — adapted from `ansible-incus`, extended to **carry bound data**: `createTicketStore({ ttlMs=30000 })` → `issue(data) → token`; `consume(token) → data | null` (single-use, expiry-checked, self-sweeping). Unit-tested.

**`lib/incusCreds.js`** — `makeCredsLoader({ getConfig }) → async loadCreds() → { cert, key }` reading `cfg.incus.clientCertPath`/`clientKeyPath` (cached per process). Shared cert/key source for the console (the existing `clientFactory` keeps its own loader; acceptable minor duplication).

**`lib/incusExec.js`**:
- `buildExecRequest({ command, width=80, height=24 }) → { command, 'wait-for-websocket':true, interactive:true, environment:{TERM:'xterm-256color'}, width, height }` — **pure, unit-tested**.
- `bridgeConsole({ request, wsUrl, creds, fingerprint, name, command, browserWs })` — the integration bridge (live-verified, not unit-tested):
  1. `request({ method:'POST', path:'/1.0/instances/<name>/exec', body: buildExecRequest({command}) })` (the fingerprint-pinning transport). On `type==='error'` → close the browser WS with the message.
  2. Read `operation = json.operation` and `fds = json.metadata.metadata.fds`.
  3. Open data WS (`fds['0']`) and control WS (`fds.control`) to `wsUrl(operation, secret)` with `{ cert, key, rejectUnauthorized:false }`; **verify the peer cert fingerprint on `upgrade`**, else terminate.
  4. Bridge: browser **binary** frame → data WS (stdin); browser **text** frame `{"resize":{"cols","rows"}}` → control WS `{"command":"window-resize","args":{"width","height"}}`; data WS message → browser. Close all on any endpoint closing.

**`lib/consoleWs.js`** — `attachConsole(httpServer, { tickets, getServerStore, loadCreds, path='/console' })`: handles `upgrade` at `path`; `consume(?ticket)` → `{ serverId, name }` (reject if invalid); resolves the server (apiUrl + fingerprint) and creds; builds the pinning `request` (via `createHttpsTransport`) and a `wsUrl` helper; calls `bridgeConsole`.

**`routes/console.js`** — `POST /api/servers/:serverId/instances/:name/console` (**`requireRole('operator')`**): validates the server exists (404 sentinel), issues a ticket bound to `{ serverId, name }`, returns `{ ticket }`. Authorization happens here; the WS carries only the opaque ticket.

**Wiring:** `createApp` creates the ticket store (`app.locals.consoleTickets`) and mounts `routes/console.js`; the bootstrap block calls `attachConsole(server, …)` before `listen` (the app already builds `http.createServer(app)`).

### Frontend (`public/`)

- **Vendored** `public/vendor/xterm/`: `xterm.js`, `xterm.css`, `xterm-addon-fit.js` (xterm 5.3.0 UMD; no build step). Loaded via `<link>`/`<script>` in `index.html`.
- **Console** button in `row()` for `status==='Running'` instances, `op-only`.
- **`#console-dialog`** modal with a `#term` container and a Close button.
- `openConsole(name)`: `POST …/console` → `{ ticket }`; open `ws://<host>/console?ticket=…`; `new Terminal()`, load fit addon, `fit()`; `term.onData(d => ws.send(<binary>))`; `ws.onmessage = e => term.write(<data>)`; on open + on window resize send `{resize:{cols,rows}}` (text); dispose the terminal + close the WS on modal close / socket close.

## Security & Testing

- Console is **operator+** (root shell inside the instance). Ticket is single-use, 30s TTL, bound to one instance; the WS has no other auth, so a leaked ticket only grants that one instance's console for 30s.
- mTLS client cert + **fingerprint pin on the WS** (verified live). Same trust posture as the REST path.
- **Tests** (`node --test`):
  - `wsTickets`: issue→consume returns bound data once; second consume → null; expired → null; unknown → null.
  - `buildExecRequest`: exact shape incl. `wait-for-websocket`/`interactive`/`environment.TERM`/width/height.
  - `routes/console.js`: operator gets a ticket (201, `{ticket}`) and the ticket resolves to the bound instance; viewer → 403; unknown server → 404.
  - Static test asserts the `console-dialog` markup + a `Console`-capable build (vendored xterm `<script>` present).
  - The WS bridge (`bridgeConsole`/`attachConsole`) is **live-verified** (Task 6), consistent with the pre-validated mechanics above.

## Deployment

- Vendored xterm assets committed under `public/vendor/xterm/`. Rebuild, bump tag `:v8 → :v9`, ArgoCD sync (Recreate).

## Open questions / follow-ups

- Later: VM serial/VGA console; choose-your-command; copy/paste helpers; reconnect on drop; per-instance console audit log.
