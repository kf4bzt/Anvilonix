# Contextual Logs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the flat, unlabeled log-source dropdown (both the main Logs dialog and the drawer's compact log view) with a small, fixed set of contextual, per-instance-type tabs, defaulting to the failure-diagnosis tab when the instance is Stopped/Error.

**Architecture:** A shared `instanceCategory(inst)` helper (extracted from the existing `projectInstance`) classifies an instance as `container`/`vm`/`oci`. `GET /api/servers/:serverId/instances/:name/logs` uses it to return `{ category, tabs: [{ source, label }] }` from a fixed per-category tab table, filtering out any raw-file tab (`lxc.log`/`qemu.log`) Incus hasn't actually reported yet. Both frontend log surfaces (the main `#logs-dialog` and the drawer's `#drawer-panel-logs`) render this `tabs` array as tab buttons instead of a `<select>`, sharing two small helper functions (`pickDefaultLogTab`, `renderLogTabs`). `/var/log/*` file browsing is removed entirely — it was only ever reachable through the dropdown this feature replaces.

**Tech Stack:** Node.js/Express (ESM, no build step), `node:test` + `supertest` for backend tests, vanilla DOM JS in `public/app.js` (no framework, no frontend test harness — this codebase verifies frontend behavior via static-HTML-string assertions in `test/static.test.js` plus live manual/API verification, not jsdom).

## Global Constraints

- Tab tables (exact source keys and labels, from the spec):
  - container (LXC): `console` → "Console output", `lxc.log` → "Startup"
  - vm: `console` → "Boot output", `qemu.log` → "Hardware"
  - oci: `console` → "Console (stdout/stderr)" (only tab)
- The `console` tab is always offered for every category. A raw-file tab (`lxc.log`, `qemu.log`) is included only if Incus's `listLogs` call reports that file for the instance.
- Default tab selection: if instance `status` is `Stopped` or `Error`, default to the non-console tab (Startup/Hardware) when one exists; otherwise default to `console`. OCI has only one tab, so it's always the default there.
- `/var/log/*` file browsing (`VAR_LOG_SOURCE_PREFIX`, `VAR_LOG_FILE_RE`, `TEXT_LOG_RE`, `listInstanceDirectory`, `getInstanceFile`) is deleted entirely, not kept behind a flag.
- Both the main Logs dialog (`#logs-dialog`) and the drawer's log workspace (`#drawer-panel-logs`) get the tab treatment — this is not scoped to one UI surface.
- No new dependencies; no build step; ESM `import`/`export` throughout, matching every existing file in this codebase.

---

### Task 1: Extract `instanceCategory` helper

**Files:**
- Create: `lib/instanceCategory.js`
- Modify: `lib/instanceView.js:1-29`
- Test: `test/instanceCategory.test.js`

**Interfaces:**
- Produces: `instanceCategory(inst)` — takes an Incus instance object (`{ type, config }` shape, `config` may be absent), returns `'vm' | 'oci' | 'container'`. Later tasks (Task 2) import this from `lib/instanceCategory.js`.

- [ ] **Step 1: Write the failing test**

Create `test/instanceCategory.test.js`:

```javascript
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instanceCategory } from '../lib/instanceCategory.js';

test('virtual-machine type classifies as vm regardless of config', () => {
  assert.equal(instanceCategory({ type: 'virtual-machine', config: {} }), 'vm');
  assert.equal(instanceCategory({ type: 'virtual-machine' }), 'vm');
});

test('a container with config["image.type"] === "oci" classifies as oci', () => {
  assert.equal(instanceCategory({ type: 'container', config: { 'image.type': 'oci' } }), 'oci');
});

test('a container with any other or missing image.type classifies as container', () => {
  assert.equal(instanceCategory({ type: 'container', config: { 'image.type': 'squashfs' } }), 'container');
  assert.equal(instanceCategory({ type: 'container', config: {} }), 'container');
  assert.equal(instanceCategory({ type: 'container' }), 'container');
});

test('missing or unrecognized type/config falls back to container, not a throw', () => {
  assert.equal(instanceCategory({}), 'container');
  assert.equal(instanceCategory(null), 'container');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/instanceCategory.test.js`
Expected: FAIL — `Cannot find module '../lib/instanceCategory.js'`

- [ ] **Step 3: Write minimal implementation**

Create `lib/instanceCategory.js`:

```javascript
// A container running an OCI/Docker image is still Incus type 'container' —
// distinguished only by config['image.type'] === 'oci'.
export function instanceCategory(inst) {
  if (inst && inst.type === 'virtual-machine') return 'vm';
  const config = (inst && inst.config) || {};
  if (config['image.type'] === 'oci') return 'oci';
  return 'container';
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/instanceCategory.test.js`
Expected: PASS, 4/4 tests

- [ ] **Step 5: Wire the helper into `projectInstance` and verify no behavior change**

In `lib/instanceView.js`, current lines 1-29 read:

```javascript
import { instanceIPv4 } from './instanceIPv4.js';

// 'tcp:0.0.0.0:8080' -> { proto:'tcp', port:'8080' }
function endpointPort(str) {
  const parts = String(str).split(':');
  return { proto: parts[0] || '', port: parts[parts.length - 1] || '' };
}

// Extract host<->container port mappings (with device key) from an instance's proxy devices.
export function instancePorts(inst) {
  const devices = (inst && (inst.expanded_devices || inst.devices)) || {};
  const ports = [];
  for (const [key, dev] of Object.entries(devices)) {
    if (!dev || dev.type !== 'proxy' || !dev.listen || !dev.connect) continue;
    const listen = endpointPort(dev.listen);
    const connect = endpointPort(dev.connect);
    ports.push({ key, host: listen.port, container: connect.port, protocol: listen.proto });
  }
  ports.sort((a, b) => Number(a.host) - Number(b.host));
  return ports;
}

// Project a (recursion=2) Incus instance into the tile view model.
export function projectInstance(inst, serverName) {
  const config = (inst && inst.config) || {};
  const loc = inst && inst.location;
  const category = inst.type === 'virtual-machine'
    ? 'vm'
    : (config['image.type'] === 'oci' ? 'oci' : 'container');
  return {
```

Replace the import line and the `category` computation:

```javascript
import { instanceIPv4 } from './instanceIPv4.js';
import { instanceCategory } from './instanceCategory.js';
```

and

```javascript
export function projectInstance(inst, serverName) {
  const config = (inst && inst.config) || {};
  const loc = inst && inst.location;
  const category = instanceCategory(inst);
  return {
```

- [ ] **Step 6: Run the full existing `instanceView` test suite to confirm zero behavior change**

Run: `cd incus-control && node --test test/instanceView.test.js`
Expected: PASS, all tests unmodified and passing — this is the regression proof that the extraction didn't change `projectInstance`'s behavior.

- [ ] **Step 7: Commit**

```bash
cd incus-control && git add lib/instanceCategory.js lib/instanceView.js test/instanceCategory.test.js
git commit -m "refactor(incus-control): extract instanceCategory helper from projectInstance"
```

---

### Task 2: Backend — contextual tabs from `/logs`, remove `/var/log` browsing

**Files:**
- Modify: `routes/instances.js:1-18` (imports/consts), `routes/instances.js:142-175` (the two log routes)
- Modify: `lib/incusClient.js:120-128` (remove `getInstanceFile`/`listInstanceDirectory`)
- Test: `test/instances-api.test.js:366-404` (rewrite the 4 existing log tests)

**Interfaces:**
- Consumes: `instanceCategory(inst)` from `lib/instanceCategory.js` (Task 1).
- Produces: `GET /api/servers/:serverId/instances/:name/logs` → `{ category: 'container'|'vm'|'oci', tabs: [{ source: string, label: string }] }`. Later tasks (3, 4) consume this exact response shape from the frontend.

- [ ] **Step 1: Write the failing tests**

In `test/instances-api.test.js`, replace the four existing tests at lines 366-404 (`'GET logs lists console + log-file basenames'` through `'viewer cannot read logs (operator only)'`) with:

```javascript
test('GET logs returns category-specific tabs, including a raw-file tab only when Incus actually reports the file', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', type: 'container', status: 'Running', config: {} }),
    listLogs: async () => ['/1.0/instances/k/logs/lxc.log'],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    category: 'container',
    tabs: [{ source: 'console', label: 'Console output' }, { source: 'lxc.log', label: 'Startup' }],
  });
});

test('GET logs omits the startup/hardware tab when Incus has not reported that file yet', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', type: 'virtual-machine', status: 'Stopped', config: {} }),
    listLogs: async () => [],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.deepEqual(res.body, { category: 'vm', tabs: [{ source: 'console', label: 'Boot output' }] });
});

test('GET logs for a VM lists console + qemu.log tabs when both are reported', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', type: 'virtual-machine', status: 'Running', config: {} }),
    listLogs: async () => ['/1.0/instances/k/logs/qemu.log', '/1.0/instances/k/logs/qemu.early.log'],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.deepEqual(res.body, {
    category: 'vm',
    tabs: [{ source: 'console', label: 'Boot output' }, { source: 'qemu.log', label: 'Hardware' }],
  });
});

test('GET logs for an OCI instance only offers the combined console tab, even if lxc.log is reported', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', type: 'container', status: 'Running', config: { 'image.type': 'oci' } }),
    listLogs: async () => ['/1.0/instances/k/logs/lxc.log'],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.deepEqual(res.body, { category: 'oci', tabs: [{ source: 'console', label: 'Console (stdout/stderr)' }] });
});

test('GET logs degrades to a console-only container view when getInstance and listLogs both fail', async () => {
  const factory = async () => ({
    getInstance: async () => { throw new Error('boom'); },
    listLogs: async () => { throw new Error('boom'); },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/logs`);
  assert.deepEqual(res.body, { category: 'container', tabs: [{ source: 'console', label: 'Console output' }] });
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

test('viewer cannot read logs (operator only)', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', type: 'container', config: {} }), listLogs: async () => [], getConsoleLog: async () => 'x' });
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }], clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const base = `/api/servers/${srv.body.id}/instances/k/logs`;
  assert.equal((await val.get(base)).status, 403);
  assert.equal((await val.get(`${base}/console`)).status, 403);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL on the new/rewritten log tests — the endpoint still returns `{ sources: [...] }`, not `{ category, tabs }`.

- [ ] **Step 3: Rewrite the routes**

In `routes/instances.js`, the current imports/consts (lines 1-18) are:

```javascript
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName, isValidMemberName } from '../lib/validate.js';
import { projectInstance, instancePorts } from '../lib/instanceView.js';
import { proxyDeviceEntry } from '../lib/ports.js';
import { nicDeviceFor, instanceNics } from '../lib/nic.js';
import { validateConfigEdit, mergeConfig, changedKeys, restartRequired } from '../lib/instanceConfig.js';
import { detectPackageManagerCommand, packageManagerFromDetectOutput, updateCountCommand, parseUpdateCount } from '../lib/guestUpdateProbe.js';
import { instanceToTemplateSpec } from '../lib/instanceToTemplateSpec.js';
import { buildCreateSpec } from '../lib/createInstanceSpec.js';
import { deleteInstanceWithStop } from '../lib/deleteInstance.js';

const ACTIONS = new Set(['start', 'stop', 'restart', 'freeze', 'unfreeze']);
const LOG_SOURCE_RE = /^[A-Za-z0-9._-]+$/;
const VAR_LOG_SOURCE_PREFIX = 'varlog:';
const VAR_LOG_FILE_RE = /^[A-Za-z0-9._-]+$/;
const TEXT_LOG_RE = /(?:\.log(?:\.\d+)?|syslog(?:\.\d+)?|messages(?:\.\d+)?|auth\.log(?:\.\d+)?|daemon\.log(?:\.\d+)?|kern\.log(?:\.\d+)?|user\.log(?:\.\d+)?|debug|dmesg|faillog|lastlog|wtmp|btmp)$/i;
```

Replace with:

```javascript
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { isValidInstanceName, isValidMemberName } from '../lib/validate.js';
import { projectInstance, instancePorts } from '../lib/instanceView.js';
import { instanceCategory } from '../lib/instanceCategory.js';
import { proxyDeviceEntry } from '../lib/ports.js';
import { nicDeviceFor, instanceNics } from '../lib/nic.js';
import { validateConfigEdit, mergeConfig, changedKeys, restartRequired } from '../lib/instanceConfig.js';
import { detectPackageManagerCommand, packageManagerFromDetectOutput, updateCountCommand, parseUpdateCount } from '../lib/guestUpdateProbe.js';
import { instanceToTemplateSpec } from '../lib/instanceToTemplateSpec.js';
import { buildCreateSpec } from '../lib/createInstanceSpec.js';
import { deleteInstanceWithStop } from '../lib/deleteInstance.js';

const ACTIONS = new Set(['start', 'stop', 'restart', 'freeze', 'unfreeze']);
const LOG_SOURCE_RE = /^[A-Za-z0-9._-]+$/;

// Fixed per-category log tabs. The console tab is always offered; a raw-file
// tab is included in the response only if Incus's listLogs call actually
// reports that file (see the /logs route below).
const LOG_TABS = {
  container: [{ source: 'console', label: 'Console output' }, { source: 'lxc.log', label: 'Startup' }],
  vm: [{ source: 'console', label: 'Boot output' }, { source: 'qemu.log', label: 'Hardware' }],
  oci: [{ source: 'console', label: 'Console (stdout/stderr)' }],
};
```

Then, the current log routes (lines 142-175) are:

```javascript
  router.get('/api/servers/:serverId/instances/:name/logs', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    let files = [];
    try { files = await c.listLogs(req.params.name); } catch { files = []; }
    const names = (Array.isArray(files) ? files : []).map((p) => String(p).split('/').pop()).filter(Boolean);
    let varLog = [];
    try {
      const entries = await c.listInstanceDirectory(req.params.name, '/var/log');
      varLog = entries
        .map((entry) => typeof entry === 'string' ? entry : (entry && (entry.name || entry.path)))
        .map((entry) => String(entry || '').split('/').pop())
        .filter((entry) => VAR_LOG_FILE_RE.test(entry) && TEXT_LOG_RE.test(entry) && !/\.(?:gz|xz|bz2|zip|zst)$/i.test(entry))
        .sort((a, b) => a.localeCompare(b));
    } catch { varLog = []; }
    res.json({ sources: ['console', ...names, ...varLog.map((file) => `${VAR_LOG_SOURCE_PREFIX}${file}`)] });
  }));

  router.get('/api/servers/:serverId/instances/:name/logs/:source', operator, asyncHandler(async (req, res) => {
    const { name, source } = req.params;
    const isVarLog = source.startsWith(VAR_LOG_SOURCE_PREFIX);
    const varLogFile = isVarLog ? source.slice(VAR_LOG_SOURCE_PREFIX.length) : '';
    if (source !== 'console' && !isVarLog && (!LOG_SOURCE_RE.test(source) || source.includes('..'))) {
      return res.status(400).json({ error: 'invalid log source' });
    }
    if (isVarLog && (!VAR_LOG_FILE_RE.test(varLogFile) || varLogFile.includes('..'))) {
      return res.status(400).json({ error: 'invalid /var/log file' });
    }
    const c = await clientFor(req, res); if (!c) return;
    let content;
    if (source === 'console') content = await c.getConsoleLog(name);
    else if (isVarLog) content = await c.getInstanceFile(name, `/var/log/${varLogFile}`);
    else content = await c.getLogFile(name, source);
    res.json({ content: content || '' });
  }));
```

Replace with:

```javascript
  router.get('/api/servers/:serverId/instances/:name/logs', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    let inst = {};
    try { inst = await c.getInstance(req.params.name); } catch { inst = {}; }
    const category = instanceCategory(inst);
    let files = [];
    try { files = await c.listLogs(req.params.name); } catch { files = []; }
    const names = new Set((Array.isArray(files) ? files : []).map((p) => String(p).split('/').pop()).filter(Boolean));
    const tabs = LOG_TABS[category].filter((tab) => tab.source === 'console' || names.has(tab.source));
    res.json({ category, tabs });
  }));

  router.get('/api/servers/:serverId/instances/:name/logs/:source', operator, asyncHandler(async (req, res) => {
    const { name, source } = req.params;
    if (source !== 'console' && (!LOG_SOURCE_RE.test(source) || source.includes('..'))) {
      return res.status(400).json({ error: 'invalid log source' });
    }
    const c = await clientFor(req, res); if (!c) return;
    const content = source === 'console' ? await c.getConsoleLog(name) : await c.getLogFile(name, source);
    res.json({ content: content || '' });
  }));
```

- [ ] **Step 4: Remove the now-dead `/var/log` client methods**

In `lib/incusClient.js`, lines 120-128 are:

```javascript
    getInstanceFile: (name, path) => callRaw('GET', `/1.0/instances/${enc(name)}/files?path=${enc(path)}`),
    listInstanceDirectory: async (name, path) => {
      const response = await callRawResponse('GET', `/1.0/instances/${enc(name)}/files?path=${enc(path)}`);
      let entries = response.json;
      if (!Array.isArray(entries)) {
        try { entries = JSON.parse(response.raw || '[]'); } catch { entries = []; }
      }
      return Array.isArray(entries) ? entries : [];
    },
  };
}
```

Delete the `getInstanceFile` and `listInstanceDirectory` entries, leaving:

```javascript
  };
}
```

(`callRawResponse` itself stays — `callRaw` still depends on it.)

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd incus-control && node --test test/instances-api.test.js test/instanceCategory.test.js test/instanceView.test.js test/incusClient.test.js`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add routes/instances.js lib/incusClient.js test/instances-api.test.js
git commit -m "feat(incus-control): /logs returns per-instance-category tabs, drop /var/log browsing"
```

---

### Task 3: Frontend — main Logs dialog tabs

**Files:**
- Modify: `public/index.html:896-905`
- Modify: `public/app.js:1282` (call site), `public/app.js:2428-2509` (logs viewer block), `public/app.js:3926-3930` (event listeners)
- Test: `test/static.test.js:28`

**Interfaces:**
- Consumes: `GET /logs` → `{ category, tabs: [{ source, label }] }` (Task 2).
- Produces: `pickDefaultLogTab(tabs, status)` and `renderLogTabs(container, tabs, activeSource, onSelect)` — module-level functions in `public/app.js`, reused by Task 4's drawer log view. `pickDefaultLogTab` returns a `source` string; `renderLogTabs` takes a DOM container element, the tabs array, the currently-active source, and an `onSelect(source)` callback invoked when a tab button is clicked.

- [ ] **Step 1: Write the failing static-markup test**

In `test/static.test.js`, after the line `assert.match(res.text, /id="logs-follow-btn"/);` (line 29), add:

```javascript
  assert.match(res.text, /id="logs-tabs"/);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — no element with `id="logs-tabs"` exists yet.

- [ ] **Step 3: Replace the dropdown in `public/index.html`**

Current (line 896-905):

```html
  <dialog id="logs-dialog">
    <div class="images-head">
      <h2 id="logs-title">Logs</h2>
      <select id="logs-source"></select>
      <button type="button" id="logs-refresh">Refresh</button>
      <button type="button" id="logs-follow-btn" class="hidden">Follow (live)</button>
      <button type="button" id="logs-explain" class="hidden">Explain</button>
      <span class="spacer"></span>
      <button type="button" id="logs-close">Close</button>
    </div>
```

Replace with:

```html
  <dialog id="logs-dialog">
    <div class="images-head">
      <h2 id="logs-title">Logs</h2>
      <div class="tabs" id="logs-tabs"></div>
      <button type="button" id="logs-refresh">Refresh</button>
      <button type="button" id="logs-follow-btn" class="hidden">Follow (live)</button>
      <button type="button" id="logs-explain" class="hidden">Explain</button>
      <span class="spacer"></span>
      <button type="button" id="logs-close">Close</button>
    </div>
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/static.test.js`
Expected: PASS

- [ ] **Step 5: Rewrite the Logs viewer in `public/app.js`**

Current block (lines 2428-2477, the state variables through `loadLogs`):

```javascript
// --- Logs viewer (operator) ----------------------------------------------
let logsInstance = null;
let logsAccum = ''; // Incus drains the console ring buffer on each read, so we accumulate reads for the console source
let logsWs = null;
let followConnecting = false;
const cleanLog = (s) => String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n');

async function openLogs(name) {
  logsInstance = name;
  logsAccum = '';
  $('#logs-title').textContent = `Logs — ${name}`;
  $('#logs-content').textContent = 'Loading…';
  $('#logs-explain').classList.toggle('hidden', !assistantEnabled);
  $('#logs-explain-note').classList.toggle('hidden', !assistantEnabled);
  $('#logs-explanation').classList.add('hidden');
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

// Switching source starts a fresh view (console accumulation resets).
function changeLogSource() { stopFollow(); logsAccum = ''; return loadLogs(); }

async function loadLogs() {
  const source = $('#logs-source').value || 'console';
  const el = $('#logs-content');
  try {
    const r = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(logsInstance)}/logs/${encodeURIComponent(source)}`);
    const text = cleanLog(r.content || '');
    if (source === 'console') {
      // The console read drains Incus's ring buffer; accumulate so Refresh appends new output instead of blanking.
      if (text.trim()) logsAccum += text;
      el.textContent = logsAccum.trim()
        ? logsAccum
        : '(no buffered console output — new output from a running instance appears here; click Refresh. Stopped instances keep no console buffer.)';
    } else {
      el.textContent = text.trim() ? text : '(empty)';
    }
    el.scrollTop = el.scrollHeight;
  } catch (e) { el.textContent = `Error: ${e.message}`; }
  $('#logs-follow-btn').classList.toggle('hidden', source !== 'console');
}
```

Replace with:

```javascript
// --- Logs viewer (operator) ----------------------------------------------
let logsInstance = null;
let logsTabs = [];
let logsActiveSource = 'console';
let logsAccum = ''; // Incus drains the console ring buffer on each read, so we accumulate reads for the console source
let logsWs = null;
let followConnecting = false;
const cleanLog = (s) => String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n');

// Shared by the main Logs dialog and the drawer's compact log view, so both
// present the same contextual, per-instance-type tabs.
function pickDefaultLogTab(tabs, status) {
  if (!Array.isArray(tabs) || tabs.length <= 1) return (tabs && tabs[0] && tabs[0].source) || 'console';
  const isFailureState = status === 'Stopped' || status === 'Error';
  if (isFailureState) {
    const nonConsole = tabs.find((t) => t.source !== 'console');
    if (nonConsole) return nonConsole.source;
  }
  return 'console';
}

function renderLogTabs(container, tabs, activeSource, onSelect) {
  container.replaceChildren();
  for (const t of tabs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tab${t.source === activeSource ? ' active' : ''}`;
    btn.textContent = t.label;
    btn.dataset.source = t.source;
    btn.addEventListener('click', () => onSelect(t.source));
    container.append(btn);
  }
}

async function openLogs(inst) {
  const name = inst.name;
  logsInstance = name;
  logsAccum = '';
  $('#logs-title').textContent = `Logs — ${name}`;
  $('#logs-content').textContent = 'Loading…';
  $('#logs-explain').classList.toggle('hidden', !assistantEnabled);
  $('#logs-explain-note').classList.toggle('hidden', !assistantEnabled);
  $('#logs-explanation').classList.add('hidden');
  $('#logs-dialog').showModal();
  logsTabs = [{ source: 'console', label: 'Console output' }];
  try {
    const r = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}/logs`);
    if (Array.isArray(r.tabs) && r.tabs.length) logsTabs = r.tabs;
  } catch { /* fall back to the single console tab */ }
  logsActiveSource = pickDefaultLogTab(logsTabs, inst.status);
  renderLogTabs($('#logs-tabs'), logsTabs, logsActiveSource, selectLogTab);
  await loadLogs();
}

// Switching tabs starts a fresh view (console accumulation resets).
function selectLogTab(source) {
  logsActiveSource = source;
  renderLogTabs($('#logs-tabs'), logsTabs, logsActiveSource, selectLogTab);
  stopFollow();
  logsAccum = '';
  loadLogs();
}

async function loadLogs() {
  const source = logsActiveSource || 'console';
  const el = $('#logs-content');
  try {
    const r = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(logsInstance)}/logs/${encodeURIComponent(source)}`);
    const text = cleanLog(r.content || '');
    if (source === 'console') {
      // The console read drains Incus's ring buffer; accumulate so Refresh appends new output instead of blanking.
      if (text.trim()) logsAccum += text;
      el.textContent = logsAccum.trim()
        ? logsAccum
        : '(no buffered console output — new output from a running instance appears here; click Refresh. Stopped instances keep no console buffer.)';
    } else {
      el.textContent = text.trim() ? text : '(empty)';
    }
    el.scrollTop = el.scrollHeight;
  } catch (e) { el.textContent = `Error: ${e.message}`; }
  $('#logs-follow-btn').classList.toggle('hidden', source !== 'console');
}
```

- [ ] **Step 6: Update the call sites and remove the stale event listener**

In `public/app.js`, line 1282 currently reads:

```javascript
  item('Logs', () => openLogs(inst.name));
```

Replace with:

```javascript
  item('Logs', () => openLogs(inst));
```

Line 3928 currently reads:

```javascript
$('#logs-source').addEventListener('change', changeLogSource);
```

Delete this line entirely (tab buttons wire their own click listeners inside `renderLogTabs`; there is no `changeLogSource` function anymore — it's been replaced by `selectLogTab`).

- [ ] **Step 7: Run the full test suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 8: Manual verification**

Start the app locally (or use the already-running dev deployment) and, against a real or fake server, open the Logs dialog for a container: confirm two tab buttons appear ("Console output", "Startup"), the correct one is active by default based on the instance's status, clicking the other tab loads its content, and "Follow (live)" only shows on the console tab.

- [ ] **Step 9: Commit**

```bash
cd incus-control && git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): main Logs dialog uses contextual per-type tabs instead of a flat dropdown"
```

---

### Task 4: Frontend — drawer log workspace tabs

**Files:**
- Modify: `public/index.html:513-517`
- Modify: `public/app.js:1105-1150` (`loadDrawerLogSources`/`loadDrawerLogs`), `public/app.js:1193-1202` (`downloadDrawerLogs`), `public/app.js:4358-4360` (event listeners)
- Test: `test/static.test.js` (same file as Task 3)

**Interfaces:**
- Consumes: `pickDefaultLogTab(tabs, status)`, `renderLogTabs(container, tabs, activeSource, onSelect)` from Task 3 (both are module-level function declarations in `public/app.js`, hoisted — usable regardless of their physical position in the file relative to the drawer code, which appears earlier in the file).
- Consumes: `GET /logs` → `{ category, tabs }` (Task 2), same as Task 3.

- [ ] **Step 1: Write the failing static-markup test**

In `test/static.test.js`, add (anywhere among the other `assert.match` lines):

```javascript
  assert.match(res.text, /id="drawer-log-tabs"/);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — no element with `id="drawer-log-tabs"` exists yet.

- [ ] **Step 3: Replace the dropdown in `public/index.html`**

Current (lines 513-517):

```html
          <div class="drawer-log-toolbar">
            <label class="drawer-log-field">
              <span>Source</span>
              <select id="drawer-log-source" aria-label="Log source"></select>
            </label>
```

Replace with:

```html
          <div class="drawer-log-toolbar">
            <label class="drawer-log-field">
              <span>Source</span>
              <div class="tabs" id="drawer-log-tabs" aria-label="Log source"></div>
            </label>
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/static.test.js`
Expected: PASS

- [ ] **Step 5: Rewrite the drawer log-loading functions in `public/app.js`**

Current (lines 1105-1150, `loadDrawerLogSources` through `loadDrawerLogs`):

```javascript
async function loadDrawerLogSources() {
  if (!selectedInstance || !currentServer) return;
  const key = `${currentServer}:${selectedInstance.name}`;
  if (drawerLogSourcesLoadedFor === key && $('#drawer-log-source')?.options.length) return;
  const select = $('#drawer-log-source');
  select.replaceChildren();
  let sources = ['console'];
  try {
    const result = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/logs`);
    if (Array.isArray(result.sources) && result.sources.length) sources = [...new Set(result.sources)];
  } catch { /* keep console fallback */ }
  const incusGroup = document.createElement('optgroup'); incusGroup.label = 'Incus';
  const varLogGroup = document.createElement('optgroup'); varLogGroup.label = 'Instance /var/log';
  for (const source of sources) {
    const option = document.createElement('option'); option.value = source;
    option.textContent = source.startsWith('varlog:') ? `/var/log/${source.slice(7)}` : source;
    (source.startsWith('varlog:') ? varLogGroup : incusGroup).append(option);
  }
  if (incusGroup.children.length) select.append(incusGroup);
  if (varLogGroup.children.length) select.append(varLogGroup);
  select.value = 'console';
  drawerLogSourcesLoadedFor = key;
}

async function loadDrawerLogs({ append = false } = {}) {
  if (!selectedInstance || !currentServer) return;
  const instanceName = selectedInstance.name;
  const source = $('#drawer-log-source')?.value || 'console';
  setDrawerLogState('Loading…');
  $('#drawer-log-refresh').disabled = true;
  try {
    const result = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(instanceName)}/logs/${encodeURIComponent(source)}`);
    const text = cleanLog(result.content || '');
    drawerLogText = append && source === 'console' ? drawerLogText + text : text;
    renderDrawerLogText();
    setDrawerLogState(`Loaded ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    const content = $('#drawer-log-content'); if (content) content.scrollTop = content.scrollHeight;
  } catch (error) {
    drawerLogText = `Error: ${error.message}`;
    renderDrawerLogText();
    setDrawerLogState('Load failed');
  } finally {
    $('#drawer-log-refresh').disabled = false;
    $('#drawer-log-follow').classList.toggle('hidden', source !== 'console');
  }
}
```

Replace with:

```javascript
let drawerLogTabs = [];
let drawerLogActiveSource = 'console';

async function loadDrawerLogSources() {
  if (!selectedInstance || !currentServer) return;
  const key = `${currentServer}:${selectedInstance.name}`;
  if (drawerLogSourcesLoadedFor === key && drawerLogTabs.length) return;
  drawerLogTabs = [{ source: 'console', label: 'Console output' }];
  try {
    const result = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(selectedInstance.name)}/logs`);
    if (Array.isArray(result.tabs) && result.tabs.length) drawerLogTabs = result.tabs;
  } catch { /* keep console fallback */ }
  drawerLogActiveSource = pickDefaultLogTab(drawerLogTabs, selectedInstance.status);
  renderLogTabs($('#drawer-log-tabs'), drawerLogTabs, drawerLogActiveSource, selectDrawerLogTab);
  drawerLogSourcesLoadedFor = key;
}

// Switching tabs starts a fresh view, mirroring the main Logs dialog's selectLogTab.
function selectDrawerLogTab(source) {
  drawerLogActiveSource = source;
  renderLogTabs($('#drawer-log-tabs'), drawerLogTabs, drawerLogActiveSource, selectDrawerLogTab);
  stopDrawerLogFollow();
  drawerLogText = '';
  loadDrawerLogs();
}

async function loadDrawerLogs({ append = false } = {}) {
  if (!selectedInstance || !currentServer) return;
  const instanceName = selectedInstance.name;
  const source = drawerLogActiveSource || 'console';
  setDrawerLogState('Loading…');
  $('#drawer-log-refresh').disabled = true;
  try {
    const result = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(instanceName)}/logs/${encodeURIComponent(source)}`);
    const text = cleanLog(result.content || '');
    drawerLogText = append && source === 'console' ? drawerLogText + text : text;
    renderDrawerLogText();
    setDrawerLogState(`Loaded ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
    const content = $('#drawer-log-content'); if (content) content.scrollTop = content.scrollHeight;
  } catch (error) {
    drawerLogText = `Error: ${error.message}`;
    renderDrawerLogText();
    setDrawerLogState('Load failed');
  } finally {
    $('#drawer-log-refresh').disabled = false;
    $('#drawer-log-follow').classList.toggle('hidden', source !== 'console');
  }
}
```

- [ ] **Step 6: Update `downloadDrawerLogs` and the event listeners**

In `public/app.js`, `downloadDrawerLogs` (around line 1195) currently reads:

```javascript
  const source = $('#drawer-log-source')?.value || 'console';
```

Replace with:

```javascript
  const source = drawerLogActiveSource || 'console';
```

Lines 4358-4360 currently read:

```javascript
$('#drawer-log-source')?.addEventListener('change', () => { stopDrawerLogFollow(); drawerLogText = ''; loadDrawerLogs(); });

$('#drawer-log-refresh')?.addEventListener('click', () => loadDrawerLogs({ append: ($('#drawer-log-source')?.value || 'console') === 'console' }));
```

Replace with:

```javascript
$('#drawer-log-refresh')?.addEventListener('click', () => loadDrawerLogs({ append: (drawerLogActiveSource || 'console') === 'console' }));
```

(The `change` listener is deleted entirely — tab buttons wire their own click listeners inside `renderLogTabs` via `selectDrawerLogTab`.)

- [ ] **Step 7: Run the full test suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 8: Manual verification**

Open the workload drawer for a stopped VM (or fake one locally) and select its Logs tab: confirm two tab buttons appear ("Boot output", "Hardware"), the Hardware tab is active by default (Stopped status), and switching tabs reloads content and resets Follow.

- [ ] **Step 9: Commit**

```bash
cd incus-control && git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): drawer log workspace uses the same contextual per-type tabs"
```

---

### Task 5: Deploy and live-verify

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh, poll until the pod reports `1/1 Running` on the new tag. No Dockerfile change — ordinary build time.

- [ ] **Step 3: Live check**

Using a throwaway admin, through the real HTTP API, against the same real multi-node "Incus Cluster" server used in prior live verifications:

1. `GET /api/servers/:serverId/instances/:name/logs` for a real LXC container (e.g. `Ubuntu-Jarvis-Test`, running, and `Ubuntu-Jarvis-Test02`, stopped): confirm the response is `{"category":"container","tabs":[{"source":"console","label":"Console output"},{"source":"lxc.log","label":"Startup"}]}` (the `lxc.log` tab present since that instance genuinely has one, confirmed in earlier design research).
2. Same call for the real stopped VM (`ubuntu-noble-default-01`): confirm `{"category":"vm","tabs":[{"source":"console","label":"Boot output"},{"source":"qemu.log","label":"Hardware"}]}`.
3. `GET /` and confirm the returned HTML contains `id="logs-tabs"` and `id="drawer-log-tabs"`, and no longer contains `id="logs-source"` or `id="drawer-log-source"`.
4. No OCI instance exists on this cluster to live-verify against — same limitation noted in the design spec, not a blocker.
5. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Contextual Logs shipped on `:vNN` — per-instance-type labeled log tabs (LXC: Console output + Startup; VM: Boot output + Hardware; OCI: Console (stdout/stderr)) replacing the old flat source dropdown in both the main Logs dialog and the drawer's compact log view, with a status-aware default tab (Stopped/Error instances open on the failure-diagnosis tab). Note that `/var/log/*` file browsing was removed entirely as part of this change, and that OCI could not be live-verified for lack of a real OCI instance on the cluster.
