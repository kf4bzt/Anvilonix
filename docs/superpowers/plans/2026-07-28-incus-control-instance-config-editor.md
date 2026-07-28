# Instance Configuration Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an operator-facing instance configuration editor (resource limits, description, and arbitrary config keys) to the existing Config dialog, closing the last gap in Roadmap Milestone 2.

**Architecture:** A pure, unit-tested lib (`lib/instanceConfig.js`) validates the editor's intent and reconciles it against the instance's live config (preserving `volatile.*`/`image.*`). A new operator-gated route reads the instance, merges, and issues a full-config `putInstance` — the same pattern already used for NIC/port removal. The frontend extends `#config-dialog` and `openConfig()` with a resource-limits block and an advanced key/value table, and a `saveConfig()` that shows a save-and-inform restart notice for running VMs.

**Tech Stack:** Node.js ESM, Express, `node --test` + `supertest`, vanilla browser JS (no build step).

## Global Constraints

- ESM only (`import`/`export`); Node 22; no new dependencies.
- Route mutations are `operator`-gated (via `requireRole('operator')`), matching every other instance mutation.
- All frontend DOM is built with `textContent`/DOM APIs — never interpolate values into `innerHTML` (XSS).
- `limits.cpu` curated field = positive whole integer only; richer forms go through the advanced table.
- `limits.memory` must match `^\d+(\.\d+)?(%|[KMGTP]i?B|B)$`.
- Advanced keys must match `^[a-z0-9]([a-z0-9._-]*)$`; may not be a curated key (`limits.cpu`/`limits.memory`) or a protected prefix (`volatile.`, `image.`).
- Incus's own error messages carry `expose: true` and surface through the existing error middleware — do not swallow them.

---

### Task 1: Pure config lib (`lib/instanceConfig.js`)

**Files:**
- Create: `incus-control/lib/instanceConfig.js`
- Test: `incus-control/test/instanceConfig.test.js`

**Interfaces:**
- Produces:
  - `CURATED_KEYS: string[]` (`['limits.cpu','limits.memory']`)
  - `validateConfigEdit(body) -> { description?, cpu, memory, config }` (throws `Error` with `statusCode:400, expose:true` on bad shape). `cpu`/`memory` are `''` when unset; `description` present only if the input had it; `config` is an object of string values.
  - `mergeConfig(currentConfig, intent) -> newConfig` (object)
  - `changedKeys(oldConfig, newConfig) -> string[]`
  - `restartRequired({ type, running, changed }) -> boolean`

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/instanceConfig.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CURATED_KEYS, validateConfigEdit, mergeConfig, changedKeys, restartRequired,
} from '../lib/instanceConfig.js';

test('CURATED_KEYS are the two limits', () => {
  assert.deepEqual(CURATED_KEYS, ['limits.cpu', 'limits.memory']);
});

test('validateConfigEdit accepts good curated values', () => {
  const i = validateConfigEdit({ description: 'web', cpu: '2', memory: '2GiB' });
  assert.equal(i.description, 'web');
  assert.equal(i.cpu, '2');
  assert.equal(i.memory, '2GiB');
  assert.deepEqual(i.config, {});
});

test('validateConfigEdit treats blank/absent cpu+memory as unset', () => {
  const i = validateConfigEdit({ cpu: '', memory: '' });
  assert.equal(i.cpu, '');
  assert.equal(i.memory, '');
  assert.equal('description' in i, false);
});

test('validateConfigEdit rejects bad cpu, memory, long description', () => {
  assert.throws(() => validateConfigEdit({ cpu: '2.5' }), /whole number/);
  assert.throws(() => validateConfigEdit({ cpu: '-1' }), /whole number/);
  assert.throws(() => validateConfigEdit({ memory: '2gigs' }), /512MiB/);
  assert.throws(() => validateConfigEdit({ description: 'x'.repeat(256) }), /255/);
});

test('validateConfigEdit validates advanced keys and blocks curated/protected', () => {
  const i = validateConfigEdit({ config: { 'boot.autostart': 'true', 'limits.processes': '100' } });
  assert.deepEqual(i.config, { 'boot.autostart': 'true', 'limits.processes': '100' });
  assert.throws(() => validateConfigEdit({ config: { 'Bad Key': 'x' } }), /invalid config key/);
  assert.throws(() => validateConfigEdit({ config: { 'limits.cpu': '4' } }), /CPU\/Memory fields/);
  assert.throws(() => validateConfigEdit({ config: { 'volatile.uuid': 'x' } }), /managed by Incus/);
});

test('mergeConfig sets/unsets curated and preserves protected keys', () => {
  const current = { 'limits.cpu': '1', 'volatile.uuid': 'abc', 'image.os': 'debian', 'boot.autostart': 'false' };
  const next = mergeConfig(current, { cpu: '4', memory: '', config: { 'boot.autostart': 'true' } });
  assert.equal(next['limits.cpu'], '4');
  assert.equal('limits.memory' in next, false);
  assert.equal(next['volatile.uuid'], 'abc');   // protected preserved
  assert.equal(next['image.os'], 'debian');     // protected preserved
  assert.equal(next['boot.autostart'], 'true'); // advanced edited
});

test('mergeConfig removes editable keys absent from the desired set', () => {
  const current = { 'boot.autostart': 'true', 'limits.processes': '100' };
  const next = mergeConfig(current, { cpu: '', memory: '', config: { 'boot.autostart': 'true' } });
  assert.equal(next['boot.autostart'], 'true');
  assert.equal('limits.processes' in next, false); // dropped
});

test('changedKeys reports adds, edits, removes', () => {
  const changed = changedKeys({ a: '1', b: '2' }, { a: '1', b: '3', c: '4' });
  assert.deepEqual(changed.sort(), ['b', 'c']);
});

test('restartRequired only for running VM limit changes', () => {
  assert.equal(restartRequired({ type: 'virtual-machine', running: true, changed: ['limits.memory'] }), true);
  assert.equal(restartRequired({ type: 'container', running: true, changed: ['limits.memory'] }), false);
  assert.equal(restartRequired({ type: 'virtual-machine', running: false, changed: ['limits.cpu'] }), false);
  assert.equal(restartRequired({ type: 'virtual-machine', running: true, changed: ['boot.autostart'] }), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/instanceConfig.test.js`
Expected: FAIL — `Cannot find module '../lib/instanceConfig.js'`.

- [ ] **Step 3: Write minimal implementation**

Create `incus-control/lib/instanceConfig.js`:

```js
// Pure helpers for editing an instance's config: curated limits + description + an
// advanced key/value table. No I/O — consumed by routes/instances.js, unit-tested here.

export const CURATED_KEYS = ['limits.cpu', 'limits.memory'];
export const PROTECTED_PREFIXES = ['volatile.', 'image.'];

const KEY_RE = /^[a-z0-9]([a-z0-9._-]*)$/;
const MEMORY_RE = /^\d+(\.\d+)?(%|[KMGTP]i?B|B)$/;
const CPU_RE = /^[1-9]\d*$/;

function isProtected(key) {
  return PROTECTED_PREFIXES.some((p) => key.startsWith(p));
}
function fail(message) {
  const e = new Error(message);
  e.statusCode = 400; e.expose = true;
  return e;
}

// Validate + normalize the editor's intent. Throws a 400-shaped Error on bad input.
export function validateConfigEdit(body = {}) {
  const intent = {};

  if ('description' in body) {
    const d = body.description;
    if (typeof d !== 'string') throw fail('description must be a string');
    if (d.length > 255) throw fail('description must be 255 characters or fewer');
    intent.description = d;
  }

  const cpu = body.cpu;
  if (cpu != null && cpu !== '') {
    if (!CPU_RE.test(String(cpu))) throw fail('CPU limit must be a positive whole number of cores');
    intent.cpu = String(cpu);
  } else intent.cpu = '';

  const memory = body.memory;
  if (memory != null && memory !== '') {
    if (!MEMORY_RE.test(String(memory))) throw fail('Memory limit must look like 512MiB, 2GiB, or 50%');
    intent.memory = String(memory);
  } else intent.memory = '';

  const config = {};
  const raw = body.config;
  if (raw != null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) throw fail('config must be an object of key/value strings');
    for (const [k, v] of Object.entries(raw)) {
      if (!KEY_RE.test(k)) throw fail(`invalid config key: ${k}`);
      if (CURATED_KEYS.includes(k)) throw fail(`use the CPU/Memory fields for ${k}, not the advanced table`);
      if (isProtected(k)) throw fail(`config key ${k} is managed by Incus and cannot be edited here`);
      config[k] = String(v);
    }
  }
  intent.config = config;
  return intent;
}

// Reconcile the intent onto the instance's live config. Protected keys are preserved;
// the advanced table is the desired end-state of the editable (non-curated, non-protected) keys.
export function mergeConfig(currentConfig = {}, intent = {}) {
  const next = { ...currentConfig };

  if (intent.cpu) next['limits.cpu'] = intent.cpu; else delete next['limits.cpu'];
  if (intent.memory) next['limits.memory'] = intent.memory; else delete next['limits.memory'];

  const desired = intent.config || {};
  for (const k of Object.keys(currentConfig)) {
    if (CURATED_KEYS.includes(k) || isProtected(k)) continue;
    if (!(k in desired)) delete next[k];
  }
  for (const [k, v] of Object.entries(desired)) next[k] = v;

  return next;
}

export function changedKeys(oldConfig = {}, newConfig = {}) {
  const keys = new Set([...Object.keys(oldConfig), ...Object.keys(newConfig)]);
  const changed = [];
  for (const k of keys) if (oldConfig[k] !== newConfig[k]) changed.push(k);
  return changed;
}

// Containers apply CPU/memory live; only a running VM needs a restart for a limit change.
export function restartRequired({ type, running, changed = [] } = {}) {
  if (!running || type !== 'virtual-machine') return false;
  return changed.some((k) => CURATED_KEYS.includes(k));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/instanceConfig.test.js`
Expected: PASS (all assertions).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/instanceConfig.js incus-control/test/instanceConfig.test.js
git commit -m "feat(incus-control): pure instance-config validate/merge lib"
```

---

### Task 2: Config route (`PUT …/instances/:name/config`)

**Files:**
- Modify: `incus-control/routes/instances.js` (add import near the other lib imports at the top; add the route before `return router;`)
- Test: `incus-control/test/instance-config-api.test.js`

**Interfaces:**
- Consumes: `validateConfigEdit`, `mergeConfig`, `changedKeys`, `restartRequired` from `lib/instanceConfig.js`; the existing `clientFor(req,res)` helper and `operator` guard inside `instanceRoutes`; client methods `getInstance(name)` and `putInstance(name, body)`.
- Produces: `PUT /api/servers/:serverId/instances/:name/config` → `200 { ok: true, restartRequired: boolean }`; `400` invalid input; `404` unknown server; `403` non-operator.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/instance-config-api.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

// Fake client: getInstance returns a VM with existing config; putInstance records the body.
function fakeFactory() {
  const calls = [];
  const client = {
    listInstances: async () => [],
    getInstance: async (n) => ({
      name: n, type: 'virtual-machine', status: 'Running',
      architecture: 'x86_64', ephemeral: false, profiles: ['default'],
      description: 'old', devices: { root: { type: 'disk' } },
      config: { 'limits.cpu': '1', 'volatile.uuid': 'abc', 'boot.autostart': 'false' },
    }),
    putInstance: async (n, body) => { calls.push(['put', n, body]); return { status: 'Success' }; },
  };
  const factory = async () => client;
  factory.calls = calls;
  return factory;
}

async function seededApp(users) {
  const factory = fakeFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('operator can edit config; merged config is PUT and restartRequired reported', async () => {
  const { app, factory, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  const res = await op.put(`/api/servers/${serverId}/instances/web/config`)
    .send({ description: 'new', cpu: '4', memory: '2GiB', config: { 'boot.autostart': 'true' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.restartRequired, true); // running VM, limits changed
  const [, name, body] = factory.calls.at(-1);
  assert.equal(name, 'web');
  assert.equal(body.config['limits.cpu'], '4');
  assert.equal(body.config['limits.memory'], '2GiB');
  assert.equal(body.config['boot.autostart'], 'true');
  assert.equal(body.config['volatile.uuid'], 'abc'); // preserved
  assert.equal(body.description, 'new');
  assert.deepEqual(body.profiles, ['default']); // untouched
});

test('invalid memory is rejected with 400 and never calls Incus', async () => {
  const { app, factory, serverId } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  const res = await op.put(`/api/servers/${serverId}/instances/web/config`).send({ memory: 'lots' });
  assert.equal(res.status, 400);
  assert.equal(factory.calls.length, 0);
});

test('unknown server 404s', async () => {
  const { app } = await seededApp([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  const res = await op.put('/api/servers/nope/instances/web/config').send({ cpu: '2' });
  assert.equal(res.status, 404);
});

test('viewer is forbidden', async () => {
  const { app, serverId } = await seededApp([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.put(`/api/servers/${serverId}/instances/web/config`).send({ cpu: '2' });
  assert.equal(res.status, 403);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/instance-config-api.test.js`
Expected: FAIL — the config route does not exist yet (valid edit returns 404/`Cannot PUT`).

- [ ] **Step 3: Write minimal implementation**

In `incus-control/routes/instances.js`, add this import alongside the other `../lib/*` imports at the top of the file:

```js
import { validateConfigEdit, mergeConfig, changedKeys, restartRequired } from '../lib/instanceConfig.js';
```

Then, inside `instanceRoutes(...)`, immediately before `return router;`, add:

```js
  router.put('/api/servers/:serverId/instances/:name/config', operator, asyncHandler(async (req, res) => {
    let intent;
    try { intent = validateConfigEdit(req.body || {}); }
    catch (e) { return res.status(e.statusCode || 400).json({ error: e.message }); }
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    const current = (inst && inst.config) || {};
    const nextConfig = mergeConfig(current, intent);
    const changed = changedKeys(current, nextConfig);
    await c.putInstance(req.params.name, {
      architecture: inst.architecture,
      config: nextConfig,
      devices: inst.devices,
      ephemeral: inst.ephemeral,
      profiles: inst.profiles,
      description: 'description' in intent ? intent.description : inst.description,
    });
    res.json({ ok: true, restartRequired: restartRequired({ type: inst.type, running: inst.status === 'Running', changed }) });
  }));
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/instance-config-api.test.js`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/instances.js incus-control/test/instance-config-api.test.js
git commit -m "feat(incus-control): PUT instance config route (limits + advanced keys)"
```

---

### Task 3: Frontend — resource-limits + advanced-keys editor in the Config dialog

**Files:**
- Modify: `incus-control/public/index.html` (add markup inside `#config-dialog`, before the `<h3>Profiles</h3>` line)
- Modify: `incus-control/public/app.js` (extend `openConfig`, add `saveConfig` + advanced-table helpers + listeners)
- Modify: `incus-control/test/static.test.js` (assert the new markup ids)
- Test: `incus-control/test/instance-config-ui.test.js`

**Interfaces:**
- Consumes: existing `api(method, path)` helper, `$(sel)` selector, `toast(msg, kind)`, `loadInstances()`, module-scope `currentServer` and `configInstance` (set by `openConfig`), and the `#config-dialog` element.
- Produces: new DOM ids `cfg-cpu`, `cfg-memory`, `cfg-desc`, `cfg-config` (advanced table `<tbody>`), `cfg-config-add` (form), `cfg-config-key`, `cfg-config-value`, `cfg-save-config`, `cfg-config-error`, `cfg-restart-note`; functions `saveConfig()`, `renderConfigRows(config)`, `collectConfigRows()`.

- [ ] **Step 1: Write the failing markup + wiring tests**

Append to `incus-control/test/static.test.js` (inside the existing `test(...)`, add these assertions before the closing `});`):

```js
  assert.match(res.text, /id="cfg-cpu"/);
  assert.match(res.text, /id="cfg-memory"/);
  assert.match(res.text, /id="cfg-desc"/);
  assert.match(res.text, /id="cfg-config"/);
  assert.match(res.text, /id="cfg-save-config"/);
```

Create `incus-control/test/instance-config-ui.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('config dialog has the resource + advanced editor and wiring', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="cfg-config-add"/);
  assert.match(html, /id="cfg-restart-note"/);
  assert.match(js, /function saveConfig\(/);
  assert.match(js, /instances\/\$\{encodeURIComponent\(configInstance\)\}\/config/);
  assert.match(js, /cfg-save-config/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/static.test.js test/instance-config-ui.test.js`
Expected: FAIL — new ids/functions not present yet.

- [ ] **Step 3a: Add the dialog markup**

In `incus-control/public/index.html`, inside `<dialog id="config-dialog">`, immediately before `<h3>Profiles</h3>`, insert:

```html
    <h3>Resource limits</h3>
    <div class="cfg-limits">
      <label>CPU <input id="cfg-cpu" inputmode="numeric" placeholder="cores, e.g. 2" /></label>
      <label>Memory <input id="cfg-memory" placeholder="e.g. 2GiB or 50%" /></label>
      <label>Description <input id="cfg-desc" maxlength="255" placeholder="optional" /></label>
    </div>
    <details class="cfg-advanced">
      <summary>Advanced config keys</summary>
      <div class="images-table-wrap">
        <table id="cfg-config-table"><thead><tr><th>Key</th><th>Value</th><th></th></tr></thead><tbody id="cfg-config"></tbody></table>
      </div>
      <form id="cfg-config-add" class="snap-row">
        <input id="cfg-config-key" placeholder="e.g. boot.autostart" />
        <input id="cfg-config-value" placeholder="value" />
        <button type="submit">Add key</button>
      </form>
    </details>
    <div class="snap-row">
      <button type="button" id="cfg-save-config">Save configuration</button>
      <span id="cfg-config-error" class="error"></span>
    </div>
    <p id="cfg-restart-note" class="muted" hidden></p>
```

- [ ] **Step 3b: Populate on open**

In `incus-control/public/app.js`, find `async function openConfig(name)`. It currently fetches `net-config`. Extend the fetch to also load the instance and populate the new fields. Locate the `Promise.all([...])` (or the single `api('GET', .../net-config ...)` call) inside `openConfig` and add a parallel instance fetch, then populate. Add this block right after the dialog is shown and `configInstance` is set:

```js
  // Populate resource limits + advanced config from the live instance.
  const inst = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(name)}`).catch(() => null);
  const cfg = (inst && inst.config) || {};
  $('#cfg-cpu').value = cfg['limits.cpu'] || '';
  $('#cfg-memory').value = cfg['limits.memory'] || '';
  $('#cfg-desc').value = (inst && inst.description) || '';
  $('#cfg-config-error').textContent = '';
  $('#cfg-restart-note').hidden = true;
  renderConfigRows(cfg);
```

- [ ] **Step 3c: Add the advanced-table + save helpers**

In `incus-control/public/app.js`, add these functions near `saveProfiles` (after it is fine):

```js
// Advanced config keys the editor manages = instance config minus curated + Incus-managed keys.
const CFG_CURATED = ['limits.cpu', 'limits.memory'];
const CFG_PROTECTED = ['volatile.', 'image.'];
function isEditableCfgKey(k) {
  return !CFG_CURATED.includes(k) && !CFG_PROTECTED.some((p) => k.startsWith(p));
}
function addConfigRow(key = '', value = '') {
  const tr = document.createElement('tr');
  const kTd = document.createElement('td');
  const kIn = document.createElement('input'); kIn.className = 'cfg-k'; kIn.value = key; kIn.placeholder = 'key';
  kTd.append(kIn);
  const vTd = document.createElement('td');
  const vIn = document.createElement('input'); vIn.className = 'cfg-v'; vIn.value = value; vIn.placeholder = 'value';
  vTd.append(vIn);
  const xTd = document.createElement('td');
  const x = document.createElement('button'); x.type = 'button'; x.textContent = '✕';
  x.addEventListener('click', () => tr.remove());
  xTd.append(x);
  tr.append(kTd, vTd, xTd);
  $('#cfg-config').append(tr);
}
function renderConfigRows(config) {
  $('#cfg-config').innerHTML = '';
  Object.keys(config).filter(isEditableCfgKey).sort().forEach((k) => addConfigRow(k, config[k]));
}
function collectConfigRows() {
  const out = {};
  $('#cfg-config').querySelectorAll('tr').forEach((tr) => {
    const k = tr.querySelector('.cfg-k').value.trim();
    const v = tr.querySelector('.cfg-v').value;
    if (k) out[k] = v;
  });
  return out;
}
async function saveConfig() {
  const err = $('#cfg-config-error'); err.textContent = '';
  const body = {
    description: $('#cfg-desc').value,
    cpu: $('#cfg-cpu').value.trim(),
    memory: $('#cfg-memory').value.trim(),
    config: collectConfigRows(),
  };
  try {
    const res = await api('PUT', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/config`, body);
    toast('Configuration saved.', 'success');
    const note = $('#cfg-restart-note');
    if (res && res.restartRequired) {
      note.textContent = `Saved. Restart ${configInstance} for the new limits to take full effect.`;
      note.hidden = false;
    } else note.hidden = true;
    await loadInstances();
  } catch (e) { err.textContent = e.message; }
}
```

- [ ] **Step 3d: Wire the listeners**

In `incus-control/public/app.js`, near the existing `$('#cfg-save-profiles').addEventListener(...)` line, add:

```js
$('#cfg-save-config').addEventListener('click', saveConfig);
$('#cfg-config-add').addEventListener('submit', (e) => {
  e.preventDefault();
  addConfigRow($('#cfg-config-key').value.trim(), $('#cfg-config-value').value);
  $('#cfg-config-key').value = ''; $('#cfg-config-value').value = '';
});
```

- [ ] **Step 4: Run the checks**

Run: `cd incus-control && node --test test/static.test.js test/instance-config-ui.test.js && node --check public/app.js`
Expected: PASS for both test files; `node --check` prints nothing (valid syntax).

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/static.test.js incus-control/test/instance-config-ui.test.js
git commit -m "feat(incus-control): instance config editor UI in the Config dialog"
```

---

### Task 4: Docs — ROADMAP, CHANGELOG, version bump

**Files:**
- Modify: `incus-control/ROADMAP.md`
- Modify: `incus-control/CHANGELOG.md`
- Modify: `incus-control/package.json` (version)

- [ ] **Step 1: Update ROADMAP.md**

In `incus-control/ROADMAP.md`, replace the `## Completed` section body and the `## Milestone 2 — Instance Workspace (v0.3)` heading so Milestone 2 reads as delivered. Set the `## Completed` list to:

```markdown
## Completed

- Milestone 1 — Modern Foundation (v0.2).
- Milestone 2 — Instance Workspace (v0.3): dedicated instance workspace, console/terminal, logs with follow/search/download, snapshots & restore, configuration editor with validation, network/storage device views, and instance-level metrics.
```

And change the Milestone 2 heading line from:

```markdown
## Milestone 2 — Instance Workspace (v0.3)
```
to:
```markdown
## Milestone 2 — Instance Workspace (v0.3) — ✅ Delivered
```

- [ ] **Step 2: Update CHANGELOG.md**

In `incus-control/CHANGELOG.md`, add this entry as the new top block (above the current first `## v0.2.0-alpha.23.5`):

```markdown
## v0.2.0-alpha.24 — Instance Configuration Editor

- Added an instance configuration editor to the Config dialog: CPU and memory limits, description, and an advanced config key/value table.
- Added `PUT /api/servers/:serverId/instances/:name/config` (operator) with validation; preserves Incus-managed `volatile.*`/`image.*` keys.
- Shows a save-and-inform restart notice when a running virtual machine's limits change.
- Completes Roadmap Milestone 2 (Instance Workspace).

```

- [ ] **Step 3: Bump package version**

In `incus-control/package.json`, change `"version": "0.2.0-alpha.23.5"` to `"version": "0.2.0-alpha.24"`.

- [ ] **Step 4: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS — all tests (existing + the new lib/route/ui tests).

- [ ] **Step 5: Commit**

```bash
git add incus-control/ROADMAP.md incus-control/CHANGELOG.md incus-control/package.json
git commit -m "docs(incus-control): mark Milestone 2 delivered; changelog + version bump"
```

---

## Delivery (after all tasks merge to main)

Runtime change — to go live it needs a new image and a manifest bump, same GitOps path as `:v30`:

```bash
podman build -t 192.168.1.156:5000/incus-control:v31 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v31
# then bump k8s/incus-control/deployment.yaml :v30 -> :v31 and push main; ArgoCD rolls it out
```

This is a separate, user-gated step — do not build/deploy without confirmation.
