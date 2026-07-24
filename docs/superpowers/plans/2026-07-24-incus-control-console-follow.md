# Incus Control — Live Console Follow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stream an instance's live console output to the browser as a "Follow" mode in the Logs dialog.

**Architecture:** Reuse the Phase-2 WS bridge (parameterized to attach the console device instead of exec) + the single-use ticket store. A new WS attach handler bridges browser↔Incus console; a new operator route issues follow tickets; the Logs dialog gets a Follow/Stop button that appends live output.

**Tech Stack:** Node.js/Express ESM, `ws`, `node:test` + `supertest`, native browser WebSocket + DOM (no build step).

## Global Constraints

- Console attach: `POST /1.0/instances/{name}/console` body `{ width: 80, height: 25, type: 'console' }` → operation with `metadata.metadata.fds = {"0","control"}`; stream `fds['0']` over `wss://…/operations/{op}/websocket?secret=…`.
- Any `ws` socket needs an `'error'` listener attached BEFORE any await (a zero-listener ws error crashes the process).
- A socket armed after an await needs a still-open guard (`if (!$('#logs-dialog').open) return;`).
- WS cleanup routes through the dialog `'close'` event (covers Close button + Escape).
- Read-only: the browser sends nothing to the console.
- Reuse existing `$`, `api`, `cleanLog`, `logsAccum`, `tickets` store.

---

### Task 1: Backend — console-device WS bridge, attach handler, ticket route, wiring

**Files:**
- Modify: `incus-control/lib/incusExec.js` (parameterize `bridgeConsole`)
- Create: `incus-control/lib/logFollowWs.js`
- Modify: `incus-control/routes/console.js` (follow ticket route)
- Modify: `incus-control/server.js` (wire `attachLogFollow`)
- Test: `incus-control/test/console-api.test.js`

**Interfaces:**
- Produces: `POST …/instances/:name/logs/follow` → `{ ticket }`; a WS endpoint at `/logs-follow?ticket=…` that streams the Incus console device. Consumed by Task 2's frontend.

- [ ] **Step 1: Write the failing follow-route test — append to `test/console-api.test.js`**

```js
test('operator gets a logs-follow ticket bound to the instance; viewer 403; unknown server 404', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });

  const op = await loggedInAgent(app, 'pw', 'op');
  const r = await op.post(`/api/servers/${srv.body.id}/instances/web/logs/follow`);
  assert.equal(r.status, 200);
  assert.ok(r.body.ticket);
  assert.deepEqual(app.locals.consoleTickets.consume(r.body.ticket), { serverId: srv.body.id, name: 'web' });

  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.post(`/api/servers/${srv.body.id}/instances/web/logs/follow`)).status, 403);
  assert.equal((await op.post(`/api/servers/nope/instances/web/logs/follow`)).status, 404);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/console-api.test.js`
Expected: FAIL — the follow route does not exist (404).

- [ ] **Step 3: Add the follow route — `routes/console.js`**

Inside `consoleRoutes`, after the existing `POST …/console` route, add:

```js
  router.post('/api/servers/:serverId/instances/:name/logs/follow', operator, asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const ticket = tickets.issue({ serverId: req.params.serverId, name: req.params.name });
    res.json({ ticket });
  }));
```

- [ ] **Step 4: Run the route test to verify it passes**

Run: `cd incus-control && node --test test/console-api.test.js`
Expected: PASS (both console-ticket and logs-follow-ticket tests).

- [ ] **Step 5: Parameterize `bridgeConsole` — `lib/incusExec.js`**

Change the `bridgeConsole` signature to accept `startPath`/`startBody`, and replace the exec POST with the parameterized version (defaults preserve exec):

Signature line — from:
```js
export async function bridgeConsole({ request, wsUrl, creds, fingerprint, name, command, browserWs }) {
```
to:
```js
export async function bridgeConsole({ request, wsUrl, creds, fingerprint, name, command, browserWs, startPath, startBody }) {
```

The exec POST — from:
```js
    start = await request({ method: 'POST', path: `/1.0/instances/${encodeURIComponent(name)}/exec`, body: buildExecRequest({ command }) });
```
to:
```js
    const path = startPath || `/1.0/instances/${encodeURIComponent(name)}/exec`;
    const body = startBody || buildExecRequest({ command });
    start = await request({ method: 'POST', path, body });
```

(Everything else in `bridgeConsole` is unchanged — fds extraction, WS dial, error listeners.)

- [ ] **Step 6: Create `lib/logFollowWs.js`**

```js
import { WebSocketServer, WebSocket } from 'ws';
import { URL } from 'node:url';
import { createHttpsTransport } from './incusTransport.js';
import { bridgeConsole } from './incusExec.js';

// Bridge a browser WebSocket to an Incus instance's live console device (read-only follow).
export function attachLogFollow(server, { tickets, getServerStore, loadCreds, path = '/logs-follow' }) {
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
    // 'error' listener BEFORE any await: a zero-listener ws error crashes the process.
    browserWs.on('error', () => { try { browserWs.close(); } catch { /* ignore */ } });
    try {
      const entry = await getServerStore().get(bound.serverId);
      if (!entry) { browserWs.close(1011, 'unknown server'); return; }
      const creds = await loadCreds();
      const base = new URL(entry.apiUrl);
      const request = createHttpsTransport({ apiUrl: entry.apiUrl, fingerprint: entry.fingerprint, clientCert: creds.cert, clientKey: creds.key });
      const wsUrl = (operation, secret) => `wss://${base.hostname}:${base.port || 8443}${operation}/websocket?secret=${secret}`;
      await bridgeConsole({
        request, wsUrl, creds, fingerprint: entry.fingerprint, name: bound.name, browserWs,
        startPath: `/1.0/instances/${encodeURIComponent(bound.name)}/console`,
        startBody: { width: 80, height: 25, type: 'console' },
      });
    } catch (e) {
      if (browserWs.readyState === WebSocket.OPEN) browserWs.close(1011, (e && e.message) || 'log follow error');
    }
  });

  return wss;
}
```

- [ ] **Step 7: Wire `attachLogFollow` in `server.js`**

At the top with the other imports, add:
```js
import { attachLogFollow } from './lib/logFollowWs.js';
```

In the `listen` bootstrap block, immediately after the `attachConsole(server, { … });` call, add:
```js
  attachLogFollow(server, {
    tickets: app.locals.consoleTickets,
    getServerStore: () => app.locals.serverStore,
    loadCreds: makeCredsLoader({ getConfig: app.locals.getConfig }),
  });
```

- [ ] **Step 8: Run the full suite**

Run: `cd incus-control && node --check lib/logFollowWs.js && npm test`
Expected: `logFollowWs.js` syntax OK; full suite PASS (the `bridgeConsole` change is default-preserving; exec/console tests still green).

- [ ] **Step 9: Commit**

```bash
cd incus-control
git add lib/incusExec.js lib/logFollowWs.js routes/console.js server.js test/console-api.test.js
git commit -m "feat(incus-control): live console-device WS follow (ticket + attach handler)"
```

---

### Task 2: Frontend — Follow/Stop control + live streaming

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: `POST …/instances/:name/logs/follow` (ticket) + the `/logs-follow` WS (Task 1); existing `$`, `api`, `cleanLog`, `logsAccum`, `logsInstance`, `loadLogs`, `changeLogSource`.

- [ ] **Step 1: Add the failing static assertion — `test/static.test.js`**

After the `id="logs-dialog"` assertion:

```js
  assert.match(res.text, /id="logs-follow-btn"/);
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — `id="logs-follow-btn"` not found.

- [ ] **Step 3: Add the Follow button to `#logs-dialog` — `index.html`**

In `#logs-dialog`'s header, add a Follow button after `#logs-refresh`:

```html
      <button type="button" id="logs-follow-btn" class="hidden">Follow (live)</button>
```

- [ ] **Step 4: Add follow state + functions — `app.js`**

Change the logs state line from `let logsInstance = null;` to include the WS state (keep `logsAccum` line as-is):

```js
let logsInstance = null;
let logsWs = null;
let followConnecting = false;
```

Add these functions immediately after `loadLogs` (before the event-wiring section):

```js
function stopFollow() {
  if (logsWs) { try { logsWs.close(); } catch { /* ignore */ } logsWs = null; }
  const btn = $('#logs-follow-btn');
  if (btn) btn.textContent = 'Follow (live)';
}

async function toggleFollow() {
  if (logsWs) { stopFollow(); return; }
  if (followConnecting) return;
  followConnecting = true;
  let ticket;
  try { ({ ticket } = await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(logsInstance)}/logs/follow`)); }
  catch (e) { followConnecting = false; alert(e.message); return; }
  if (!$('#logs-dialog').open) { followConnecting = false; return; } // dialog closed during the await
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/logs-follow?ticket=${ticket}`);
  ws.binaryType = 'arraybuffer';
  logsWs = ws;
  followConnecting = false;
  $('#logs-follow-btn').textContent = 'Stop';
  const dec = new TextDecoder();
  ws.onmessage = (e) => {
    if (logsWs !== ws) return; // stale socket
    logsAccum += cleanLog(dec.decode(new Uint8Array(e.data)));
    const el = $('#logs-content');
    el.textContent = logsAccum;
    el.scrollTop = el.scrollHeight;
  };
  ws.onclose = () => { if (logsWs === ws) { logsWs = null; $('#logs-follow-btn').textContent = 'Follow (live)'; } };
  ws.onerror = () => { /* onclose fires next */ };
}
```

- [ ] **Step 5: Toggle the Follow button visibility in `loadLogs`; stop follow on source change**

In `loadLogs`, after computing `const source = …`, add the button visibility toggle:

```js
  $('#logs-follow-btn').classList.toggle('hidden', source !== 'console');
```

In `changeLogSource`, call `stopFollow()` first (before resetting the accumulator):

```js
function changeLogSource() { stopFollow(); logsAccum = ''; return loadLogs(); }
```

- [ ] **Step 6: Wire the events — `app.js`**

Near the other logs wirings (`$('#logs-close')…`), add:

```js
$('#logs-follow-btn').addEventListener('click', toggleFollow);
$('#logs-dialog').addEventListener('close', stopFollow); // Close button + Escape tear down the socket
```

- [ ] **Step 7: Verify syntax and run tests**

Run: `cd incus-control && node --check public/app.js && node --test test/static.test.js && npm test`
Expected: syntax OK; static test PASS; full suite PASS.

- [ ] **Step 8: Commit**

```bash
cd incus-control
git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): Follow (live) console streaming in the Logs dialog"
```

---

## Deployment (controller, after all tasks pass review)

1. Bump `k8s/incus-control/deployment.yaml` image `:v27` → `:v28`.
2. `podman build -t 192.168.1.156:5000/incus-control:v28 incus-control/`
3. `podman push --tls-verify=false 192.168.1.156:5000/incus-control:v28`
4. Commit the bump; `git push origin main`.
5. ArgoCD hard refresh; wait for deploy to report `:v28`; `kubectl rollout status`.
6. Live-verify: on a running instance, open Logs → console → Follow; confirm live output streams; Stop and Close tear the socket down (no leak); viewer has no Logs button.

## Self-Review Notes

- **Spec coverage:** Task 1 = bridge parameterization + attach handler + ticket route + wiring + route test; Task 2 = Follow button + streaming + lifecycle + static test. Deploy = ship + live-verify.
- **Bridge reuse:** `bridgeConsole` default path/body preserve exec; console device passes `startPath`/`startBody`. Same tested error-listener handling.
- **WS safety:** `browserWs` `'error'` listener before await (backend); post-await open guard + stale-socket guard + dialog-`close` cleanup + reentrancy guard (frontend).
- **Read-only:** browser sends nothing; console input path unused.
