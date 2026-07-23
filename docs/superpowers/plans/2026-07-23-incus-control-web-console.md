# Incus Control — Phase 2: Web Console Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An interactive xterm.js console (operator+) for running instances, proxied through the backend to Incus's exec API over mTLS.

**Architecture:** browser xterm.js ⟷ ws (single-use ticket) ⟷ backend ⟷ wss+mTLS+pin ⟷ Incus exec. Pure/testable units (ticket store, exec-request builder, ticket route); the WS bridge is integration code with pre-validated mechanics, live-verified at the end.

**Tech Stack:** Node 22, Express 4, `ws`, `node:test`, `supertest`, vendored xterm.js 5.3.0 (no build step).

## Global Constraints

- No build step; plain ESM (backend) + vendored UMD xterm (frontend globals `Terminal`, `FitAddon.FitAddon`).
- **Console gate: `requireRole('operator')`** at ticket issuance; the WS itself carries only an opaque single-use ticket (30s TTL) bound to `{ serverId, name }`.
- **Validated exec mechanics (do not change):** `POST /1.0/instances/<n>/exec` body `{ command, 'wait-for-websocket':true, interactive:true, environment:{TERM:'xterm-256color'}, width, height }` → async op; `operation = json.operation`; `fds = json.metadata.metadata.fds` (`{ "0", "control" }`); WS `wss://<host>:<port><operation>/websocket?secret=<secret>` with `{ cert, key, rejectUnauthorized:false }`; **pin the peer fingerprint on the `upgrade` event**.
- **Console command:** `['sh', '-c', 'exec bash || exec sh']`.
- **Browser↔backend WS protocol:** browser **binary** frames = stdin; browser **text** frames `{"resize":{"cols","rows"}}` = resize; backend forwards Incus output as binary to the browser.
- Image tag explicit; bump `:v8 → :v9`. Deployment uses `strategy: Recreate`.

---

### Task 1: Ticket store carrying bound data

**Files:**
- Create: `incus-control/lib/wsTickets.js`
- Test: `incus-control/test/wsTickets.test.js`

**Interfaces:**
- Produces: `createTicketStore({ ttlMs? }) → { issue(data) → token, consume(token) → data | null }`.

- [ ] **Step 1: Write `incus-control/test/wsTickets.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketStore } from '../lib/wsTickets.js';

test('issue → consume returns the bound data exactly once', () => {
  const store = createTicketStore();
  const t = store.issue({ serverId: 's1', name: 'web' });
  assert.deepEqual(store.consume(t), { serverId: 's1', name: 'web' });
  assert.equal(store.consume(t), null); // single-use
});

test('unknown token → null', () => {
  assert.equal(createTicketStore().consume('nope'), null);
});

test('expired ticket → null', () => {
  const store = createTicketStore({ ttlMs: -1 });
  const t = store.issue({ x: 1 });
  assert.equal(store.consume(t), null);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/wsTickets.test.js`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Implement `incus-control/lib/wsTickets.js`**

```js
import { randomBytes } from 'node:crypto';

export function createTicketStore({ ttlMs = 30000 } = {}) {
  const tickets = new Map(); // token -> { data, exp }
  return {
    issue(data) {
      const now = Date.now();
      for (const [tok, v] of tickets) if (v.exp <= now) tickets.delete(tok);
      const token = randomBytes(24).toString('hex');
      tickets.set(token, { data, exp: now + ttlMs });
      return token;
    },
    consume(token) {
      const entry = tickets.get(token);
      if (!entry) return null;
      tickets.delete(token);
      return Date.now() < entry.exp ? entry.data : null;
    },
  };
}
```

- [ ] **Step 4: Run it — verify it passes**

Run: `cd incus-control && node --test test/wsTickets.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/wsTickets.js incus-control/test/wsTickets.test.js
git commit -m "feat(incus-control): single-use ticket store carrying bound data"
```

---

### Task 2: exec-request builder + creds loader

**Files:**
- Create: `incus-control/lib/incusExec.js` (the `buildExecRequest` export; the bridge is added in Task 4)
- Create: `incus-control/lib/incusCreds.js`
- Test: `incus-control/test/incusExec.test.js`

**Interfaces:**
- Produces: `buildExecRequest({ command, width?, height? }) → object`; `makeCredsLoader({ getConfig }) → async () → { cert, key }`.

- [ ] **Step 1: Write `incus-control/test/incusExec.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildExecRequest } from '../lib/incusExec.js';

test('buildExecRequest produces the interactive exec body', () => {
  const r = buildExecRequest({ command: ['sh', '-c', 'exec bash || exec sh'] });
  assert.deepEqual(r, {
    command: ['sh', '-c', 'exec bash || exec sh'],
    'wait-for-websocket': true,
    interactive: true,
    environment: { TERM: 'xterm-256color' },
    width: 80,
    height: 24,
  });
});

test('buildExecRequest honors explicit size', () => {
  const r = buildExecRequest({ command: ['sh'], width: 120, height: 40 });
  assert.equal(r.width, 120);
  assert.equal(r.height, 40);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/incusExec.test.js`
Expected: FAIL — cannot find module / `buildExecRequest` not exported.

- [ ] **Step 3: Create `incus-control/lib/incusExec.js`** (bridge added in Task 4; this task only the builder)

```js
export function buildExecRequest({ command, width = 80, height = 24 }) {
  return {
    command,
    'wait-for-websocket': true,
    interactive: true,
    environment: { TERM: 'xterm-256color' },
    width,
    height,
  };
}
```

- [ ] **Step 4: Create `incus-control/lib/incusCreds.js`**

```js
import { readFile } from 'node:fs/promises';

// Shared mTLS client cert/key loader (cached per process).
export function makeCredsLoader({ getConfig }) {
  let creds;
  return async function loadCreds() {
    if (creds) return creds;
    const cfg = await getConfig();
    const [cert, key] = await Promise.all([
      readFile(cfg.incus.clientCertPath),
      readFile(cfg.incus.clientKeyPath),
    ]);
    creds = { cert, key };
    return creds;
  };
}
```

- [ ] **Step 5: Run the test — verify it passes**

Run: `cd incus-control && node --test test/incusExec.test.js`
Expected: PASS (2 tests).

- [ ] **Step 6: Commit**

```bash
git add incus-control/lib/incusExec.js incus-control/lib/incusCreds.js incus-control/test/incusExec.test.js
git commit -m "feat(incus-control): exec-request builder + shared mTLS creds loader"
```

---

### Task 3: Console ticket route + createApp wiring

**Files:**
- Create: `incus-control/routes/console.js`
- Modify: `incus-control/server.js` (createApp: ticket store + mount route)
- Test: `incus-control/test/console-api.test.js`

**Interfaces:**
- Consumes: `createTicketStore` (Task 1), `getServerStore`, `requireRole`.
- Produces: `POST /api/servers/:serverId/instances/:name/console` (operator+) → `{ ticket }`; `app.locals.consoleTickets`.

- [ ] **Step 1: Write `incus-control/test/console-api.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('operator gets a console ticket bound to the instance; viewer 403; unknown server 404', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });

  const op = await loggedInAgent(app, 'pw', 'op');
  const r = await op.post(`/api/servers/${srv.body.id}/instances/web/console`);
  assert.equal(r.status, 200);
  assert.ok(r.body.ticket);
  assert.deepEqual(app.locals.consoleTickets.consume(r.body.ticket), { serverId: srv.body.id, name: 'web' });

  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.post(`/api/servers/${srv.body.id}/instances/web/console`)).status, 403);
  assert.equal((await op.post(`/api/servers/nope/instances/web/console`)).status, 404);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/console-api.test.js`
Expected: FAIL — route not mounted (404) / `app.locals.consoleTickets` undefined.

- [ ] **Step 3: Create `incus-control/routes/console.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

export function consoleRoutes({ getServerStore, tickets }) {
  const router = Router();
  const operator = requireRole('operator');

  router.post('/api/servers/:serverId/instances/:name/console', operator, asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const ticket = tickets.issue({ serverId: req.params.serverId, name: req.params.name });
    res.json({ ticket });
  }));

  return router;
}
```

- [ ] **Step 4: Wire into `incus-control/server.js`**

Add imports:
```js
import { createTicketStore } from './lib/wsTickets.js';
import { consoleRoutes } from './routes/console.js';
```
In the stores block (after `serverStore`), add:
```js
  const consoleTickets = createTicketStore();
  app.locals.consoleTickets = consoleTickets;
```
After `app.use(instanceRoutes(...))` (and near the other route mounts), add:
```js
  app.use(consoleRoutes({ getServerStore, tickets: consoleTickets }));
```

- [ ] **Step 5: Run the suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add incus-control/routes/console.js incus-control/server.js incus-control/test/console-api.test.js
git commit -m "feat(incus-control): console ticket route (operator-gated)"
```

---

### Task 4: WS bridge + upgrade wiring (integration; live-verified)

**Files:**
- Modify: `incus-control/lib/incusExec.js` (add `bridgeConsole`)
- Create: `incus-control/lib/consoleWs.js`
- Modify: `incus-control/server.js` (bootstrap: `attachConsole`)

**Interfaces:**
- Consumes: `buildExecRequest`, `createHttpsTransport` + `normalizeFingerprint` (existing), `makeCredsLoader` (Task 2), `app.locals.consoleTickets` / `app.locals.serverStore` / `app.locals.getConfig`.
- Produces: `bridgeConsole({ request, wsUrl, creds, fingerprint, name, command, browserWs })`; `attachConsole(server, { tickets, getServerStore, loadCreds, path? })`.

*(No unit test — WS-to-Incus bridging is validated live in Task 6. Transcribe exactly.)*

- [ ] **Step 1: Add `bridgeConsole` to `incus-control/lib/incusExec.js`**

Add these imports at the top of the file:
```js
import { WebSocket } from 'ws';
import { normalizeFingerprint } from './incusTransport.js';
```
Append:
```js
// Bridge a browser WebSocket to an Incus interactive exec session.
// wsUrl(operation, secret) -> full wss URL; creds = { cert, key }; request = the fingerprint-pinning transport.
export async function bridgeConsole({ request, wsUrl, creds, fingerprint, name, command, browserWs }) {
  const failed = (msg) => { if (browserWs.readyState === WebSocket.OPEN) browserWs.close(1011, msg); };

  let start;
  try {
    start = await request({ method: 'POST', path: `/1.0/instances/${encodeURIComponent(name)}/exec`, body: buildExecRequest({ command }) });
  } catch (e) { failed((e && e.message) || 'exec failed'); return; }

  const json = start.json || {};
  if (json.type === 'error') { failed(json.error || 'exec failed'); return; }
  const operation = json.operation;
  const fds = json.metadata && json.metadata.metadata && json.metadata.metadata.fds;
  if (!operation || !fds || !fds['0']) { failed('exec did not return a websocket'); return; }

  const want = normalizeFingerprint(fingerprint);
  const openIncusWs = (secret) => {
    const ws = new WebSocket(wsUrl(operation, secret), { cert: creds.cert, key: creds.key, rejectUnauthorized: false });
    ws.on('upgrade', (res) => {
      const got = normalizeFingerprint(res.socket.getPeerCertificate && res.socket.getPeerCertificate().fingerprint256);
      if (!want || got !== want) ws.terminate();
    });
    return ws;
  };

  const dataWs = openIncusWs(fds['0']);
  const ctrlWs = fds.control ? openIncusWs(fds.control) : null;

  const closeAll = () => {
    for (const w of [dataWs, ctrlWs, browserWs]) {
      try { if (w && (w.readyState === WebSocket.OPEN || w.readyState === WebSocket.CONNECTING)) w.close(); } catch { /* ignore */ }
    }
  };

  dataWs.on('message', (buf) => { if (browserWs.readyState === WebSocket.OPEN) browserWs.send(buf); });
  dataWs.on('close', closeAll);
  dataWs.on('error', closeAll);

  // The control socket MUST have an 'error' listener: a 'ws' error with zero
  // listeners throws and would crash the whole process (not just this session).
  if (ctrlWs) { ctrlWs.on('close', closeAll); ctrlWs.on('error', closeAll); }

  browserWs.on('message', (data, isBinary) => {
    if (isBinary) { if (dataWs.readyState === WebSocket.OPEN) dataWs.send(data); return; }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (msg && msg.resize && ctrlWs && ctrlWs.readyState === WebSocket.OPEN) {
      ctrlWs.send(JSON.stringify({ command: 'window-resize', args: { width: String(msg.resize.cols), height: String(msg.resize.rows) } }));
    }
  });
  browserWs.on('close', closeAll);
  browserWs.on('error', closeAll);

  // If the browser already went away during setup, its 'close' fired before these
  // listeners existed — tear the Incus sockets down now.
  if (browserWs.readyState === WebSocket.CLOSING || browserWs.readyState === WebSocket.CLOSED) closeAll();
}
```

- [ ] **Step 2: Create `incus-control/lib/consoleWs.js`**

```js
import { WebSocketServer, WebSocket } from 'ws';
import { URL } from 'node:url';
import { createHttpsTransport } from './incusTransport.js';
import { bridgeConsole } from './incusExec.js';

const CONSOLE_COMMAND = ['sh', '-c', 'exec bash || exec sh'];

export function attachConsole(server, { tickets, getServerStore, loadCreds, path = '/console' }) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { socket.destroy(); return; }
    if (url.pathname !== path) return; // not ours — leave for other listeners
    const bound = tickets.consume(url.searchParams.get('ticket'));
    if (!bound) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, bound));
  });

  wss.on('connection', async (browserWs, bound) => {
    // Attach an 'error' listener BEFORE any await: a 'ws' error with zero listeners
    // throws and would crash the whole process during the async setup window.
    browserWs.on('error', () => { try { browserWs.close(); } catch { /* ignore */ } });
    try {
      const entry = await getServerStore().get(bound.serverId);
      if (!entry) { browserWs.close(1011, 'unknown server'); return; }
      const creds = await loadCreds();
      const base = new URL(entry.apiUrl);
      const request = createHttpsTransport({ apiUrl: entry.apiUrl, fingerprint: entry.fingerprint, clientCert: creds.cert, clientKey: creds.key });
      const wsUrl = (operation, secret) => `wss://${base.hostname}:${base.port || 8443}${operation}/websocket?secret=${secret}`;
      await bridgeConsole({ request, wsUrl, creds, fingerprint: entry.fingerprint, name: bound.name, command: CONSOLE_COMMAND, browserWs });
    } catch (e) {
      if (browserWs.readyState === WebSocket.OPEN) browserWs.close(1011, (e && e.message) || 'console error');
    }
  });

  return wss;
}
```

- [ ] **Step 3: Wire `attachConsole` into the `incus-control/server.js` bootstrap block**

Add imports:
```js
import { attachConsole } from './lib/consoleWs.js';
import { makeCredsLoader } from './lib/incusCreds.js';
```
In the `if (import.meta.url === ...)` block, after `const server = http.createServer(app);` and before `server.listen(...)`, add:
```js
  attachConsole(server, {
    tickets: app.locals.consoleTickets,
    getServerStore: () => app.locals.serverStore,
    loadCreds: makeCredsLoader({ getConfig: app.locals.getConfig }),
  });
```

- [ ] **Step 4: Sanity — full suite still green (no new unit tests here)**

Run: `cd incus-control && npm test`
Expected: all existing tests PASS (this task adds no tests; it must not break any). Also verify the server module imports cleanly:
Run: `cd incus-control && node -e "import('./lib/consoleWs.js').then(()=>console.log('ok'))"`
Expected: prints `ok` (no import/syntax errors).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusExec.js incus-control/lib/consoleWs.js incus-control/server.js
git commit -m "feat(incus-control): exec WS bridge + /console upgrade wiring"
```

---

### Task 5: Frontend — Console button + xterm terminal

*(Controller vendors the xterm assets into `public/vendor/xterm/` before this task runs; they are present when you start.)*

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: `POST /api/servers/:id/instances/:name/console`, the `/console` WS, vendored `Terminal` + `FitAddon` globals.

- [ ] **Step 1: Add failing static assertions to `incus-control/test/static.test.js`**

Add to the existing test body:
```js
  assert.match(res.text, /id="console-dialog"/);
  assert.match(res.text, /vendor\/xterm\/xterm\.js/);
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — markup absent.

- [ ] **Step 3: Update `incus-control/public/index.html`**

In `<head>`, after the existing stylesheet link, add:
```html
  <link rel="stylesheet" href="/vendor/xterm/xterm.css" />
```
Just before `<script src="/app.js" type="module"></script>`, add the vendored UMD scripts (must load before app.js):
```html
  <script src="/vendor/xterm/xterm.js"></script>
  <script src="/vendor/xterm/xterm-addon-fit.js"></script>
```
Before `<dialog id="create-dialog">`, add the console modal:
```html
  <dialog id="console-dialog">
    <div class="images-head">
      <h2 id="console-title">Console</h2>
      <span class="spacer"></span>
      <button type="button" id="console-close">Close</button>
    </div>
    <div id="term" class="term-wrap"></div>
  </dialog>
```

- [ ] **Step 4: Add styles to `incus-control/public/styles.css`**

Append:
```css
#console-dialog { width: min(1000px, 94vw); }
.term-wrap { width: 100%; height: 60vh; margin-top: .4rem; }
```

- [ ] **Step 5: Update `incus-control/public/app.js`**

Add a Console button in `row()` for running instances — after the Restart button and before Delete:
```js
  if (running) btn('Console', () => openConsole(inst.name));
```

Add console state + functions (near the other helpers):
```js
let consoleWs = null, term = null, fitAddon = null, consoleOpen = false;

async function openConsole(name) {
  if (consoleOpen) return; // guard reentrancy (double-click / second instance before the modal opens)
  consoleOpen = true;
  let ticket;
  try { ({ ticket } = await api('POST', `/api/servers/${currentServer}/instances/${name}/console`)); }
  catch (e) { consoleOpen = false; alert(e.message); return; }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  consoleWs = new WebSocket(`${proto}://${location.host}/console?ticket=${ticket}`);
  consoleWs.binaryType = 'arraybuffer';
  term = new Terminal({ cursorBlink: true, fontFamily: 'monospace', fontSize: 13 });
  fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  $('#console-title').textContent = `Console — ${name}`;
  $('#console-dialog').showModal();
  term.open($('#term'));
  fitAddon.fit();
  const enc = new TextEncoder();
  term.onData((d) => { if (consoleWs && consoleWs.readyState === WebSocket.OPEN) consoleWs.send(enc.encode(d)); });
  consoleWs.onopen = () => { fitAddon.fit(); sendConsoleResize(); term.focus(); };
  consoleWs.onmessage = (e) => { term.write(new Uint8Array(e.data)); };
  consoleWs.onclose = () => { if (term) term.write('\r\n[connection closed]\r\n'); };
  window.addEventListener('resize', sendConsoleResize);
}

function sendConsoleResize() {
  if (!fitAddon || !term) return;
  fitAddon.fit();
  if (consoleWs && consoleWs.readyState === WebSocket.OPEN) {
    consoleWs.send(JSON.stringify({ resize: { cols: term.cols, rows: term.rows } }));
  }
}

// Single cleanup path — fires on the dialog's 'close' event, so Escape-key
// dismissal cleans up too (not just the Close button). Idempotent.
function closeConsole() {
  window.removeEventListener('resize', sendConsoleResize);
  if (consoleWs) { try { consoleWs.close(); } catch { /* ignore */ } consoleWs = null; }
  if (term) { try { term.dispose(); } catch { /* ignore */ } term = null; }
  fitAddon = null;
  consoleOpen = false;
}
```

Wire the close button + the dialog close event (so Escape also cleans up):
```js
$('#console-close').addEventListener('click', () => $('#console-dialog').close());
$('#console-dialog').addEventListener('close', closeConsole);
```

- [ ] **Step 6: Run the static test + full suite**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 7: Commit**

```bash
git add incus-control/public/index.html incus-control/public/styles.css incus-control/public/app.js incus-control/test/static.test.js
git commit -m "feat(incus-control): xterm.js web console (Console button + modal)"
```

---

### Task 6: Ship it (image `:v9`) + live-verify

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Bump the image tag** `incus-control:v8` → `incus-control:v9`.

- [ ] **Step 2: Commit**

```bash
git add k8s/incus-control/deployment.yaml
git commit -m "chore(incus-control): bump image to :v9 (web console)"
```

- [ ] **Step 3: (Controller) build, push, deploy, live-verify**

```bash
podman build -t 192.168.1.156:5000/incus-control:v9 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v9
git push origin main
kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite
kubectl -n incus-control rollout status deploy/incus-control
```
Live-verify (real browser): start an instance → click **Console** → a shell prompt appears, typing works, output renders, resizing the window resizes the terminal; a viewer account sees no Console button and cannot obtain a ticket (403). Also confirm a fresh browser hard-refresh loads xterm without console errors.

---

## Self-Review

**Spec coverage:**
- Ticket store with bound data (spec §Backend) → Task 1. ✔
- exec-request builder + creds loader (spec §Backend) → Task 2. ✔
- Operator-gated ticket route + wiring (spec §Backend/Security) → Task 3. ✔
- WS bridge (exec POST → fds → mTLS WS + pin → byte bridge + resize) + upgrade wiring (spec §Backend) → Task 4. ✔
- Vendored xterm + Console button (running, op-only) + modal + WS wiring (spec §Frontend) → Task 5. ✔
- `:v9` deploy + live-verify (spec §Deployment/Testing) → Task 6. ✔

**Non-goals honored:** exec-only (no serial/VGA), one session per modal, no recording. Console shown only for running instances (Task 5 `if (running)`).

**Placeholder scan:** none; every code step has complete content; the WS bridge uses the pre-validated shapes (fds at `metadata.metadata.fds`, pin on `upgrade`).

**Type consistency:** ticket `issue(data)`/`consume()→data` matches between Task 1, Task 3 route, and Task 4 `attachConsole`. `buildExecRequest` shape matches Task 2 test and Task 4 bridge. `bridgeConsole` params match between Task 4's definition and `attachConsole`'s call. Browser↔backend protocol (binary=stdin, text `{resize:{cols,rows}}`) matches between Task 4 (`browserWs.on('message')`) and Task 5 (`term.onData` binary send + `sendConsoleResize` text). `wsUrl(operation, secret)` matches between Task 4's `attachConsole` and `bridgeConsole`.
