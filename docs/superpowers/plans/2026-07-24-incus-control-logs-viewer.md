# Incus Control — Instance Logs Viewer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** View instance logs (console + log files) for containers, VMs, and OCI containers, with a source selector.

**Architecture:** The transport also returns the raw response body so non-JSON endpoints work; the Incus client gets `listLogs`/`getConsoleLog`/`getLogFile`; two operator-gated routes list sources and fetch content; a frontend Logs dialog (source dropdown + Refresh + scrollable pre) opens from every tile.

**Tech Stack:** Node.js/Express ESM, `node:test` + `supertest`, native browser DOM (no build step).

## Global Constraints

- `GET /1.0/instances/{name}/console` and `/logs/{file}` return raw text; `/logs` returns a JSON envelope whose `metadata` is an array of file paths.
- Log routes are **operator-gated**. Source name must be `console` or match `/^[A-Za-z0-9._-]+$/` else 400.
- Content responses are `{ content: "<text>" }`; the list response is `{ sources: ["console", ...] }`.
- Build all DOM via `createElement`/`textContent`; `encodeURIComponent` instance name and source in URLs.
- Use existing helpers `$` and `api` (throws `Error(json.error)` on non-2xx).

---

### Task 1: Transport `raw` + client log methods (TDD)

**Files:**
- Modify: `incus-control/lib/incusTransport.js`
- Modify: `incus-control/lib/incusClient.js`
- Test: `incus-control/test/incusClient.test.js`

**Interfaces:**
- Produces: transport resolves `{ statusCode, json, raw }`. Client gains `listLogs(name)` (→ array of paths), `getConsoleLog(name)` (→ text), `getLogFile(name, file)` (→ text). Consumed by Task 2's routes.

- [ ] **Step 1: Write failing tests — append to `test/incusClient.test.js`**

```js
test('getConsoleLog returns the raw response body', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances/web/console': { statusCode: 200, json: {}, raw: 'boot line\r\nready' },
  });
  const client = createIncusClient({ request });
  assert.equal(await client.getConsoleLog('web'), 'boot line\r\nready');
});

test('listLogs returns the log-file path list', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances/web/logs': { statusCode: 200, json: { type: 'sync', metadata: ['/1.0/instances/web/logs/lxc.log'] } },
  });
  const client = createIncusClient({ request });
  assert.deepEqual(await client.listLogs('web'), ['/1.0/instances/web/logs/lxc.log']);
});

test('getLogFile returns raw file content', async () => {
  const { request, calls } = fakeTransport({
    'GET /1.0/instances/web/logs/lxc.log': { statusCode: 200, json: {}, raw: 'lxc log content' },
  });
  const client = createIncusClient({ request });
  assert.equal(await client.getLogFile('web', 'lxc.log'), 'lxc log content');
  assert.equal(calls[0].path, '/1.0/instances/web/logs/lxc.log');
});

test('a raw request surfaces an Incus error envelope', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances/web/console': { statusCode: 404, json: { type: 'error', error: 'not found', error_code: 404 } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.getConsoleLog('web'), /not found/);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: FAIL — `getConsoleLog`/`listLogs`/`getLogFile` are not functions.

- [ ] **Step 3: Add `raw` to the transport resolve — `lib/incusTransport.js`**

In `lib/incusTransport.js`, change the `res.on('end', …)` resolve to include `raw`:

```js
        res.on('end', () => {
          let json;
          try { json = raw ? JSON.parse(raw) : {}; } catch { json = {}; }
          resolve({ statusCode: res.statusCode, json, raw });
        });
```

- [ ] **Step 4: Add `callRaw` + log methods — `lib/incusClient.js`**

In `lib/incusClient.js`, add `callRaw` immediately after the existing `call` function (inside `createIncusClient`, before `const enc = encodeURIComponent;`):

```js
  async function callRaw(method, path) {
    const { statusCode, json, raw } = await request({ method, path });
    if (json && json.type === 'error') {
      const e = new Error(json.error || `incus error ${statusCode}`);
      e.statusCode = json.error_code || statusCode || 500; e.expose = true; throw e;
    }
    if (statusCode >= 400) { const e = new Error(`incus error ${statusCode}`); e.statusCode = statusCode; throw e; }
    return raw || '';
  }
```

Then add three methods to the returned object (e.g. next to `getInstance`):

```js
    listLogs: (name) => call('GET', `/1.0/instances/${enc(name)}/logs`),
    getConsoleLog: (name) => callRaw('GET', `/1.0/instances/${enc(name)}/console`),
    getLogFile: (name, file) => callRaw('GET', `/1.0/instances/${enc(name)}/logs/${enc(file)}`),
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: PASS.

- [ ] **Step 6: Run the full suite**

Run: `cd incus-control && npm test`
Expected: all pass (the transport `raw` addition is additive; no existing behavior changes).

- [ ] **Step 7: Commit**

```bash
cd incus-control
git add lib/incusTransport.js lib/incusClient.js test/incusClient.test.js
git commit -m "feat(incus-control): expose raw transport body + console/log-file client methods"
```

---

### Task 2: Log routes (list sources + fetch content) (TDD)

**Files:**
- Modify: `incus-control/routes/instances.js`
- Test: `incus-control/test/instances-api.test.js`

**Interfaces:**
- Consumes: `listLogs`, `getConsoleLog`, `getLogFile` (Task 1).
- Produces: `GET …/instances/:name/logs` → `{ sources }`; `GET …/instances/:name/logs/:source` → `{ content }`.

- [ ] **Step 1: Write failing tests — append to `test/instances-api.test.js`**

```js
test('GET logs lists console + log-file basenames', async () => {
  const factory = async () => ({ listLogs: async () => ['/1.0/instances/k/logs/lxc.log', '/1.0/instances/k/logs/qemu.log'] });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.sources, ['console', 'lxc.log', 'qemu.log']);
});

test('GET logs/:source returns console + file content; invalid source 400', async () => {
  const factory = async () => ({ getConsoleLog: async () => 'CONSOLE OUT', getLogFile: async (n, f) => `FILE ${f}` });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/logs`;
  assert.equal((await ad.get(`${base}/console`)).body.content, 'CONSOLE OUT');
  assert.equal((await ad.get(`${base}/lxc.log`)).body.content, 'FILE lxc.log');
  assert.equal((await ad.get(`${base}/bad!source`)).status, 400);
});

test('logs list degrades to console-only when listLogs fails', async () => {
  const factory = async () => ({ listLogs: async () => { throw new Error('boom'); } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  assert.deepEqual((await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`)).body.sources, ['console']);
});

test('viewer cannot read logs (operator only)', async () => {
  const factory = async () => ({ listLogs: async () => [], getConsoleLog: async () => 'x' });
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }], clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const base = `/api/servers/${srv.body.id}/instances/k/logs`;
  assert.equal((await val.get(base)).status, 403);
  assert.equal((await val.get(`${base}/console`)).status, 403);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — log routes not present (404).

- [ ] **Step 3: Add the routes — `routes/instances.js`**

Add a source-name guard near the top of the file (after the `ACTIONS` set):

```js
const LOG_SOURCE_RE = /^[A-Za-z0-9._-]+$/;
```

Inside `instanceRoutes`, add these two routes (e.g. after the DELETE ports route, before `return router;`):

```js
  router.get('/api/servers/:serverId/instances/:name/logs', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    let files = [];
    try { files = await c.listLogs(req.params.name); } catch { files = []; }
    const names = (Array.isArray(files) ? files : []).map((p) => String(p).split('/').pop()).filter(Boolean);
    res.json({ sources: ['console', ...names] });
  }));

  router.get('/api/servers/:serverId/instances/:name/logs/:source', operator, asyncHandler(async (req, res) => {
    const { name, source } = req.params;
    if (source !== 'console' && !LOG_SOURCE_RE.test(source)) {
      return res.status(400).json({ error: 'invalid log source' });
    }
    const c = await clientFor(req, res); if (!c) return;
    const content = source === 'console' ? await c.getConsoleLog(name) : await c.getLogFile(name, source);
    res.json({ content: content || '' });
  }));
```

- [ ] **Step 4: Run the API test file, then the full suite**

Run: `cd incus-control && node --test test/instances-api.test.js && npm test`
Expected: new tests PASS; full suite PASS.

- [ ] **Step 5: Commit**

```bash
cd incus-control
git add routes/instances.js test/instances-api.test.js
git commit -m "feat(incus-control): operator routes to list and read instance logs"
```

---

### Task 3: Logs dialog + tile button

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/public/styles.css`
- Modify: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: `GET …/instances/:name/logs` and `…/logs/:source` (Task 2); existing `$`, `api`, `tile()`.

- [ ] **Step 1: Add the failing static assertion — `test/static.test.js`**

Inside the existing `test('serves the SPA shell at /', …)`, after the `id="ports-dialog"` assertion:

```js
  assert.match(res.text, /id="logs-dialog"/);
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — `id="logs-dialog"` not found.

- [ ] **Step 3: Add the `#logs-dialog` markup — `index.html`**

Add immediately after the `#ports-dialog` closing `</dialog>`:

```html
  <dialog id="logs-dialog">
    <div class="images-head">
      <h2 id="logs-title">Logs</h2>
      <select id="logs-source"></select>
      <button type="button" id="logs-refresh">Refresh</button>
      <span class="spacer"></span>
      <button type="button" id="logs-close">Close</button>
    </div>
    <pre id="logs-content" class="logs-content"></pre>
  </dialog>
```

- [ ] **Step 4: Add the CSS — `styles.css`**

Append:

```css
#logs-dialog { width: min(900px, 94vw); }
.logs-content { max-height: 65vh; overflow: auto; white-space: pre-wrap; word-break: break-word; font-family: monospace; font-size: .8rem; background: #0b0f14; padding: .6rem; margin-top: .4rem; }
```

- [ ] **Step 5: Add the Logs button in `tile()` — `app.js`**

In `public/app.js`, in `tile()`, after the Console button line (`if (running) btn('Console', () => openConsole(inst.name));`), add:

```js
  btn('Logs', () => openLogs(inst.name));
```

- [ ] **Step 6: Add the logs functions — `app.js`**

Add this block immediately before the event-wiring section (near the other `$('#...').addEventListener` lines):

```js
// --- Logs viewer (operator) ----------------------------------------------
let logsInstance = null;
const cleanLog = (s) => String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n');

async function openLogs(name) {
  logsInstance = name;
  $('#logs-title').textContent = `Logs — ${name}`;
  $('#logs-content').textContent = 'Loading…';
  $('#logs-dialog').showModal();
  const sel = $('#logs-source');
  sel.replaceChildren();
  let sources = ['console'];
  try {
    const r = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/logs`);
    if (Array.isArray(r.sources) && r.sources.length) sources = r.sources;
  } catch { /* fall back to console */ }
  for (const s of sources) { const o = document.createElement('option'); o.value = s; o.textContent = s; sel.append(o); }
  sel.value = 'console';
  await loadLogs();
}

async function loadLogs() {
  const source = $('#logs-source').value || 'console';
  $('#logs-content').textContent = 'Loading…';
  try {
    const r = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(logsInstance)}/logs/${encodeURIComponent(source)}`);
    const text = cleanLog(r.content || '');
    $('#logs-content').textContent = text.trim() ? text : '(empty)';
    $('#logs-content').scrollTop = $('#logs-content').scrollHeight;
  } catch (e) { $('#logs-content').textContent = `Error: ${e.message}`; }
}
```

- [ ] **Step 7: Wire the events — `app.js`**

Near the other wirings (e.g. by `$('#console-close')…`), add:

```js
$('#logs-close').addEventListener('click', () => $('#logs-dialog').close());
$('#logs-refresh').addEventListener('click', loadLogs);
$('#logs-source').addEventListener('change', loadLogs);
```

- [ ] **Step 8: Verify syntax and run tests**

Run: `cd incus-control && node --check public/app.js && node --test test/static.test.js && npm test`
Expected: syntax OK; static test PASS; full suite PASS.

- [ ] **Step 9: Commit**

```bash
cd incus-control
git add public/index.html public/app.js public/styles.css test/static.test.js
git commit -m "feat(incus-control): Logs dialog on every tile (console + log-file selector)"
```

---

## Deployment (controller, after all tasks pass review)

1. Bump `k8s/incus-control/deployment.yaml` image `:v25` → `:v26`.
2. `podman build -t 192.168.1.156:5000/incus-control:v26 incus-control/`
3. `podman push --tls-verify=false 192.168.1.156:5000/incus-control:v26`
4. Commit the bump; `git push origin main`.
5. ArgoCD hard refresh; wait for deploy to report `:v26`; `kubectl rollout status`.
6. Live-verify: open Logs on the OCI container (uptime-kuma output), switch source to `lxc.log`, open Logs on a stopped instance (retained buffer), confirm a viewer has no Logs button.

## Self-Review Notes

- **Spec coverage:** Task 1 = transport `raw` + client log methods; Task 2 = list/content routes + guard + operator gate; Task 3 = dialog + tile button + ANSI cleanup + static test. Deploy = ship + live-verify.
- **Shape consistency:** list route → `{sources:[...]}` consumed by `openLogs`; content route → `{content}` consumed by `loadLogs`. `getConsoleLog`/`getLogFile` return the transport `raw`.
- **Security:** operator-gated routes; source-name regex guard (`console` or `[A-Za-z0-9._-]+`) blocks traversal; `enc()` encodes the path segment.
- **Display:** ANSI + CR stripped client-side for readability; content via `textContent` (no XSS); auto-scroll to newest.
