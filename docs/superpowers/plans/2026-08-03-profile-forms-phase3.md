# Profile Forms (Phase 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the raw-JSON editor for **profiles** with a structured form: config (curated cpu/mem + advanced key/value, reusing `instanceConfig.js`) + a **devices editor** with full forms for nic/disk/gpu/proxy (+ raw device escape hatch). Completes the resource-forms epic.

**Architecture:** Pure tested `lib/profileForm.js` (device schemas + builders + validation); config handled by the existing `lib/instanceConfig.js`. Schema served via `GET /api/profile-schema`; `public/app.js` renders forms and posts structured values; the route assembles `{ description, config, devices }`. Profiles are cluster-wide (no per-member step).

**Tech Stack:** Node/Express ESM, `node --test` + `supertest`, vanilla `public/app.js` (string-assertion tests).

## Global Constraints

- No build step. Pure/route logic gets `node --test`/`supertest`; front-end via string-assertion. `app.js` can't import lib — renders from served schema, posts structured values; building runs in the route.
- Incus profile body: `{ name, description, config:{...}, devices:{ <name>:{ type, ...stringKeys } } }`. All config/device values are strings.
- Config reuses `instanceConfig.js`: `validateConfigEdit({description,cpu,memory,config})` → intent; `mergeConfig(existingConfig, intent)` → final config (preserves `volatile.*`/`image.*`, rejects curated keys in the advanced table).
- Profiles are **cluster-wide** — no `?target` / per-member step.
- Edit: `name` locked; devices are replaced with the edited set; config merged.
- Admin-gated. Storage/networks/instances unchanged.
- Deploy target image: `192.168.1.156:5000/incus-control:v54`; manifest `k8s/incus-control/deployment.yaml`.
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Pure profile/device core (`lib/profileForm.js`)

**Files:**
- Create: `incus-control/lib/profileForm.js`
- Test: `incus-control/test/profile-form.test.js`

**Interfaces:** `DEVICE_TYPES`, `deviceTypeSchema(type)`, `buildDevice(type, values)`, `buildDevices(list)`, `validateProfile({ name, devices }, opts?)`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_TYPES, deviceTypeSchema, buildDevice, buildDevices, validateProfile } from '../lib/profileForm.js';

test('device schemas exist for the four form types', () => {
  assert.deepEqual(DEVICE_TYPES, ['nic', 'disk', 'gpu', 'proxy']);
  assert.ok(deviceTypeSchema('disk').fields.some((f) => f.key === 'pool'));
  assert.equal(deviceTypeSchema('nope'), null);
});

test('buildDevice emits {type, ...nonblank strings}; raw type passes through', () => {
  assert.deepEqual(buildDevice('disk', { pool: 'incus', path: '/', size: '', source: '' }), { type: 'disk', pool: 'incus', path: '/' });
  assert.deepEqual(buildDevice('proxy', { listen: 'tcp:0.0.0.0:80', connect: 'tcp:127.0.0.1:80' }), { type: 'proxy', listen: 'tcp:0.0.0.0:80', connect: 'tcp:127.0.0.1:80' });
  assert.deepEqual(buildDevice('unix-char', { path: '/dev/ttyUSB0', mode: '0660' }), { type: 'unix-char', path: '/dev/ttyUSB0', mode: '0660' }); // raw passthrough
});

test('buildDevices assembles a name->device map, skipping unnamed', () => {
  const m = buildDevices([
    { name: 'root', type: 'disk', values: { pool: 'incus', path: '/' } },
    { name: 'eth0', type: 'nic', values: { network: 'incusbr0' } },
    { name: '', type: 'nic', values: { network: 'x' } },
  ]);
  assert.deepEqual(Object.keys(m), ['root', 'eth0']);
  assert.equal(m.root.type, 'disk'); assert.equal(m.eth0.network, 'incusbr0');
});

test('validateProfile enforces name (create), device names/types, and per-type required keys', () => {
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'root', type: 'disk', values: { pool: 'incus', path: '/' } }] }).ok, true);
  assert.equal(validateProfile({ name: 'bad name', devices: [] }).ok, false);
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'd', type: 'disk', values: {} }] }).ok, false);        // disk needs pool or source
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'x', type: 'proxy', values: { listen: 'tcp:...' } }] }).ok, false); // proxy needs connect
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'n', type: 'nic', values: {} }] }).ok, false);          // nic needs network or nictype
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'dup', type: 'nic', values: { network: 'a' } }, { name: 'dup', type: 'nic', values: { network: 'b' } }] }).ok, false); // dup name
  assert.equal(validateProfile({ devices: [] }, { edit: true }).ok, true);  // edit: no name required
});
```

- [ ] **Step 2: Run → fails.** `cd incus-control && node --test test/profile-form.test.js`

- [ ] **Step 3: Implement `lib/profileForm.js`**

```js
// Pure profile device logic: type schemas, device building, validation. Config is handled
// by lib/instanceConfig.js (curated cpu/mem + advanced key/value). No I/O.

const SCHEMAS = {
  nic: { fields: [
    { key: 'network', label: 'Network (managed)', type: 'text', help: 'a managed network name (preferred)' },
    { key: 'nictype', label: 'NIC type', type: 'select', options: ['', 'bridged', 'macvlan', 'physical', 'ovn'], help: 'use instead of network for unmanaged parents' },
    { key: 'parent', label: 'Parent interface', type: 'text', help: 'with nictype (e.g. br0, ens18)' },
    { key: 'name', label: 'Guest interface name', type: 'text', help: 'e.g. eth0' },
    { key: 'ipv4.address', label: 'IPv4 address', type: 'text' },
    { key: 'hwaddr', label: 'MAC address', type: 'text' },
  ] },
  disk: { fields: [
    { key: 'pool', label: 'Storage pool', type: 'text', help: 'for a pool-backed volume / root disk' },
    { key: 'path', label: 'Path', type: 'text', help: '/ for the root disk; a mountpoint for extra disks' },
    { key: 'source', label: 'Source', type: 'text', help: 'host path or volume (for non-root disks)' },
    { key: 'size', label: 'Size', type: 'text', help: 'e.g. 20GiB' },
  ] },
  gpu: { fields: [
    { key: 'gputype', label: 'GPU type', type: 'select', options: ['physical', 'mdev', 'mig'] },
    { key: 'pci', label: 'PCI address', type: 'text' },
    { key: 'id', label: 'Card id', type: 'text' },
    { key: 'vendorid', label: 'Vendor id', type: 'text' },
    { key: 'productid', label: 'Product id', type: 'text' },
  ] },
  proxy: { fields: [
    { key: 'listen', label: 'Listen (host)', type: 'text', help: 'e.g. tcp:0.0.0.0:8080', required: true },
    { key: 'connect', label: 'Connect (instance)', type: 'text', help: 'e.g. tcp:127.0.0.1:80', required: true },
    { key: 'bind', label: 'Bind', type: 'select', options: ['', 'host', 'instance'] },
    { key: 'nat', label: 'NAT', type: 'select', options: ['', 'true', 'false'] },
  ] },
};

export const DEVICE_TYPES = ['nic', 'disk', 'gpu', 'proxy'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const DEV_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function deviceTypeSchema(type) {
  const s = SCHEMAS[type];
  return s ? { type, fields: s.fields } : null;
}

export function buildDevice(type, values = {}) {
  const dev = { type };
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined || v === null || v === '') continue;
    dev[k] = String(v);
  }
  return dev;
}

export function buildDevices(list = []) {
  const map = {};
  for (const d of list) {
    if (!d || !d.name) continue;
    map[d.name] = buildDevice(d.type, d.values || {});
  }
  return map;
}

function deviceRequiredError(d) {
  const v = d.values || {};
  const has = (k) => v[k] !== undefined && v[k] !== '';
  if (d.type === 'disk' && !has('pool') && !has('source')) return `disk "${d.name}" needs a pool or source`;
  if (d.type === 'proxy' && (!has('listen') || !has('connect'))) return `proxy "${d.name}" needs listen and connect`;
  if (d.type === 'nic' && !has('network') && !has('nictype')) return `nic "${d.name}" needs a network or nictype`;
  return null;
}

export function validateProfile({ name, devices = [] } = {}, opts = {}) {
  const errors = [];
  if (!opts.edit && (!name || !NAME_RE.test(name))) errors.push('valid profile name required');
  const seen = new Set();
  for (const d of devices) {
    if (!d.name || !DEV_NAME_RE.test(d.name)) { errors.push('each device needs a valid name'); continue; }
    if (seen.has(d.name)) errors.push(`duplicate device name: ${d.name}`);
    seen.add(d.name);
    if (!d.type) errors.push(`device "${d.name}" needs a type`);
    const req = deviceRequiredError(d);
    if (req) errors.push(req);
  }
  return { ok: errors.length === 0, errors };
}
```

- [ ] **Step 4: Run → PASS.**

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/profileForm.js incus-control/test/profile-form.test.js
git commit -m "feat(incus-control): pure profile device schema/build/validation"
```

---

### Task 2: Schema route + dedicated profile create/update

**Files:**
- Modify: `incus-control/routes/resourceMgmt.js`
- Test: `incus-control/test/profile-api.test.js`

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function profClient(calls = []) {
  const client = {
    createProfile: async (body) => { calls.push(['create', body]); return {}; },
    getProfile: async () => ({ description: 'old', config: { 'limits.cpu': '2', 'image.os': 'ubuntu', 'boot.autostart': 'true' }, devices: {} }),
    updateProfile: async (name, body) => { calls.push(['update', name, body]); return {}; },
  };
  return async () => client;
}
async function seed(calls) {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: profClient(calls) });
  const admin = await loggedInAgent(app);
  const id = (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
  return { app, admin, id };
}

test('schema route serves device types + curated config keys', async () => {
  const res = await (await loggedInAgent((await makeApp()).app)).get('/api/profile-schema');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.deviceTypes, ['nic', 'disk', 'gpu', 'proxy']);
  assert.ok(res.body.config.curated.includes('limits.cpu'));
});

test('create assembles config (cpu/mem + advanced) and devices map', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.post(`/api/servers/${id}/profiles`).send({
    name: 'web', description: 'd', cpu: '2', memory: '2GiB', config: { 'boot.autostart': 'true' },
    devices: [{ name: 'root', type: 'disk', values: { pool: 'incus', path: '/' } }, { name: 'eth0', type: 'nic', values: { network: 'incusbr0' } }],
  });
  assert.equal(res.status, 201);
  const body = calls.find((c) => c[0] === 'create')[1];
  assert.equal(body.name, 'web');
  assert.equal(body.config['limits.cpu'], '2');
  assert.equal(body.config['limits.memory'], '2GiB');
  assert.equal(body.config['boot.autostart'], 'true');
  assert.equal(body.devices.root.type, 'disk');
  assert.equal(body.devices.eth0.network, 'incusbr0');
});

test('edit merges config (preserves image.*/volatile.*) and sets devices', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.put(`/api/servers/${id}/profiles/web`).send({ description: 'new', cpu: '4', memory: '', config: {}, devices: [] });
  assert.equal(res.status, 200);
  const body = calls.find((c) => c[0] === 'update')[2];
  assert.equal(body.config['limits.cpu'], '4');
  assert.equal(body.config['image.os'], 'ubuntu');    // protected preserved
  assert.ok(!('boot.autostart' in body.config));       // advanced key removed (not in new set)
  assert.deepEqual(body.devices, {});
});

test('validation + admin gating', async () => {
  const calls = []; const { app, admin, id } = await seed(calls);
  assert.equal((await admin.post(`/api/servers/${id}/profiles`).send({ name: 'p', devices: [{ name: 'd', type: 'disk', values: {} }] })).status, 400);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${id}/profiles`).send({ name: 'x', devices: [] })).status, 403);
});
```

- [ ] **Step 2: Run → fails.** `cd incus-control && node --test test/profile-api.test.js`

- [ ] **Step 3: Rework `routes/resourceMgmt.js`** — add imports:

```js
import { DEVICE_TYPES, deviceTypeSchema, buildDevices, validateProfile } from '../lib/profileForm.js';
import { CURATED_KEYS, PROTECTED_PREFIXES, validateConfigEdit, mergeConfig } from '../lib/instanceConfig.js';
```

Exclude `profiles` from the generic POST/PUT guard:

```js
    if (type !== 'storage-pools' && type !== 'networks' && type !== 'profiles') {
```

Add before `return router;`:

```js
  router.get('/api/profile-schema', asyncHandler(async (_req, res) => {
    const deviceSchemas = {};
    for (const t of DEVICE_TYPES) deviceSchemas[t] = deviceTypeSchema(t);
    res.json({ deviceTypes: DEVICE_TYPES, deviceSchemas, config: { curated: CURATED_KEYS, protectedPrefixes: PROTECTED_PREFIXES } });
  }));

  router.post('/api/servers/:serverId/profiles', admin, asyncHandler(async (req, res) => {
    const { name, description = '', cpu, memory, config = {}, devices = [] } = req.body || {};
    const v = validateProfile({ name, devices });
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const intent = validateConfigEdit({ description, cpu, memory, config });   // throws 400 on bad config
    const c = await clientFor(req, res); if (!c) return;
    await c.createProfile({ name, description: intent.description ?? description ?? '', config: mergeConfig({}, intent), devices: buildDevices(devices) });
    res.status(201).json({ ok: true, name });
  }));

  router.put('/api/servers/:serverId/profiles/:name', admin, asyncHandler(async (req, res) => {
    const { description = '', cpu, memory, config = {}, devices = [] } = req.body || {};
    const v = validateProfile({ devices }, { edit: true });
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const intent = validateConfigEdit({ description, cpu, memory, config });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getProfile(req.params.name);
    await c.updateProfile(req.params.name, { description: intent.description ?? existing.description ?? '', config: mergeConfig(existing.config || {}, intent), devices: buildDevices(devices) });
    res.json({ ok: true });
  }));
```

- [ ] **Step 4: Run test + syntax.** `cd incus-control && node --test test/profile-api.test.js && node --check routes/resourceMgmt.js`

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/resourceMgmt.js incus-control/test/profile-api.test.js
git commit -m "feat(incus-control): profile schema route + form-aware create/update"
```

---

### Task 3: Front-end profile editor (config + devices)

**Files:**
- Modify: `incus-control/public/index.html` (`#profile-editor-dialog`)
- Modify: `incus-control/public/app.js` (route Profiles New/Edit; config curated+advanced; devices editor)
- Modify: `incus-control/public/styles.css` (reuse; minor)
- Test: `incus-control/test/profile-ui.test.js`

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('profile editor dialog: name/desc, config, devices sections', () => {
  assert.match(html, /id="prof-ed-dialog"/);
  assert.match(html, /id="prof-ed-cpu"/);
  assert.match(html, /id="prof-ed-config"/);   // advanced key/value table
  assert.match(html, /id="prof-ed-devices"/);  // devices editor
  assert.match(html, /id="prof-ed-add-device"/);
});

test('profile form is schema-driven and routed from the Profiles tab', () => {
  assert.match(js, /function openProfileEditor/);
  assert.match(js, /profile-schema/);
  assert.match(js, /function saveProfile/);
  assert.match(js, /function renderDeviceCard|addDeviceCard/);
  assert.match(js, /rtab === 'profiles'\) return openProfileEditor\('new'\)/);
  assert.match(js, /type === 'profiles'\) return openProfileEditor\('edit'/);
});
```

- [ ] **Step 2: Run → fails.**

- [ ] **Step 3: Add `#profile-editor-dialog` to `index.html`** (adjacent to the other editors):

```html
<dialog id="profile-editor-dialog">
  <div class="images-head"><h2 id="prof-ed-title">New profile</h2><span class="spacer"></span></div>
  <div class="snap-row">
    <label>Name <input id="prof-ed-name" autocomplete="off" /></label>
    <label>Description <input id="prof-ed-desc" autocomplete="off" /></label>
  </div>
  <h3>Config</h3>
  <div class="snap-row">
    <label>CPU <input id="prof-ed-cpu" placeholder="e.g. 2 or 0-3" /></label>
    <label>Memory <input id="prof-ed-mem" placeholder="e.g. 2GiB" /></label>
  </div>
  <div class="prof-adv"><h4>Advanced config</h4><div id="prof-ed-config" class="kv-table"></div><button type="button" id="prof-ed-add-cfg" class="ghost compact">+ key</button></div>
  <h3>Devices</h3>
  <div id="prof-ed-devices"></div>
  <button type="button" id="prof-ed-add-device" class="ghost">+ Add device</button>
  <p id="prof-ed-error" class="error"></p>
  <menu><button type="button" id="prof-ed-cancel">Cancel</button><button type="button" id="prof-ed-save">Save</button></menu>
</dialog>
```

- [ ] **Step 4: Add the profile editor logic to `app.js`**

```js
let profileSchema = null;
let profEditState = null;

async function ensureProfileSchema() { if (!profileSchema) profileSchema = await api('GET', '/api/profile-schema'); return profileSchema; }

function kvRow(k = '', v = '') {
  return `<div class="snap-row kv-row"><input class="kv-k" placeholder="key" value="${String(k).replace(/"/g,'&quot;')}"/><input class="kv-v" placeholder="value" value="${String(v).replace(/"/g,'&quot;')}"/><button type="button" class="ghost compact kv-del">✕</button></div>`;
}

function renderDeviceCard(name = '', type = 'nic', values = {}) {
  const schema = profileSchema.deviceSchemas[type];
  const typeOpts = [...profileSchema.deviceTypes, 'raw'].map((t) => `<option value="${t}" ${t===type?'selected':''}>${t}</option>`).join('');
  let fieldsHtml;
  if (schema) {
    fieldsHtml = schema.fields.map((f) => {
      const val = values[f.key] ?? '';
      if (f.type === 'select') return `<label>${escapeHtml(f.label)}<select data-dk="${f.key}">${(f.options||[]).map((o)=>`<option value="${o}" ${String(val)===o?'selected':''}>${o||'—'}</option>`).join('')}</select></label>`;
      return `<label>${escapeHtml(f.label)}${f.required?' *':''}<input data-dk="${f.key}" value="${String(val).replace(/"/g,'&quot;')}" placeholder="${(f.help||'').replace(/"/g,'&quot;')}"/></label>`;
    }).join('');
  } else {
    // raw device: freeform incus type + key/value rows
    fieldsHtml = `<label>Device type <input data-draw-type value="${escapeHtml(type==='raw'?'':type)}" placeholder="e.g. unix-char"/></label><div class="draw-kv">${Object.entries(values).filter(([k])=>k!=='type').map(([k,v])=>kvRow(k,v)).join('')||kvRow()}</div><button type="button" class="ghost compact draw-add">+ key</button>`;
  }
  return `<div class="device-card" data-dtype="${type}"><div class="snap-row"><label>Name <input class="dev-name" value="${String(name).replace(/"/g,'&quot;')}" placeholder="e.g. eth0, root"/></label><label>Type <select class="dev-type">${typeOpts}</select></label><button type="button" class="ghost compact danger dev-del">Remove</button></div><div class="dev-fields">${fieldsHtml}</div></div>`;
}

async function openProfileEditor(mode, name = null) {
  await ensureProfileSchema();
  let existing = null;
  if (mode === 'edit') existing = await api('GET', `/api/servers/${currentServer}/profiles/${encodeURIComponent(name)}`);
  profEditState = { mode, name };
  $('#prof-ed-title').textContent = mode === 'edit' ? `Edit profile ${name}` : 'New profile';
  $('#prof-ed-name').value = mode === 'edit' ? name : ''; $('#prof-ed-name').disabled = mode === 'edit';
  $('#prof-ed-desc').value = existing?.description || '';
  const cfg = existing?.config || {};
  $('#prof-ed-cpu').value = cfg['limits.cpu'] || '';
  $('#prof-ed-mem').value = cfg['limits.memory'] || '';
  const curated = profileSchema.config.curated; const prot = profileSchema.config.protectedPrefixes;
  const adv = Object.entries(cfg).filter(([k]) => !curated.includes(k) && !prot.some((p)=>k.startsWith(p)));
  $('#prof-ed-config').innerHTML = adv.map(([k,v]) => kvRow(k,v)).join('');
  $('#prof-ed-devices').innerHTML = Object.entries(existing?.devices || {}).map(([dn, d]) => renderDeviceCard(dn, DEVICE_TYPES_HAS(d.type) ? d.type : 'raw', d)).join('');
  $('#prof-ed-error').textContent = '';
  $('#profile-editor-dialog').showModal();
}
function DEVICE_TYPES_HAS(t) { return profileSchema.deviceTypes.includes(t); }

function collectDevices() {
  const list = [];
  document.querySelectorAll('#prof-ed-devices .device-card').forEach((card) => {
    const name = card.querySelector('.dev-name').value.trim();
    let type = card.querySelector('.dev-type').value;
    const values = {};
    card.querySelectorAll('[data-dk]').forEach((el) => { if (el.value !== '') values[el.dataset.dk] = el.value; });
    const rawType = card.querySelector('[data-draw-type]');
    if (rawType) { type = rawType.value.trim() || 'none'; card.querySelectorAll('.draw-kv .kv-row').forEach((r) => { const k=r.querySelector('.kv-k').value.trim(); const v=r.querySelector('.kv-v').value; if (k) values[k]=v; }); }
    list.push({ name, type, values });
  });
  return list;
}

async function saveProfile() {
  const { mode, name } = profEditState;
  const config = {};
  document.querySelectorAll('#prof-ed-config .kv-row').forEach((r) => { const k=r.querySelector('.kv-k').value.trim(); const v=r.querySelector('.kv-v').value; if (k) config[k]=v; });
  const body = { description: $('#prof-ed-desc').value, cpu: $('#prof-ed-cpu').value, memory: $('#prof-ed-mem').value, config, devices: collectDevices() };
  try {
    if (mode === 'edit') await api('PUT', `/api/servers/${currentServer}/profiles/${encodeURIComponent(name)}`, body);
    else await api('POST', `/api/servers/${currentServer}/profiles`, { name: $('#prof-ed-name').value, ...body });
    $('#profile-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#prof-ed-error').textContent = e.message; }
}
```

Route Profiles New/Edit — update `newResource`/`editResource`:

```js
function newResource() {
  if (rtab === 'storage') return openPoolEditor('new');
  if (rtab === 'networks') return openNetworkEditor('new');
  if (rtab === 'profiles') return openProfileEditor('new');
  const type = typeForTab(rtab); openResourceEditor(type, 'new', null, RESOURCE_TEMPLATES[type]);
}
async function editResource(type, name) {
  if (type === 'storage-pools') return openPoolEditor('edit', name);
  if (type === 'networks') return openNetworkEditor('edit', name);
  if (type === 'profiles') return openProfileEditor('edit', name);
  // ...existing raw path...
}
```

Wire controls + delegated handlers (near the other editor wiring):

```js
$('#prof-ed-cancel')?.addEventListener('click', () => $('#profile-editor-dialog').close());
$('#prof-ed-save')?.addEventListener('click', saveProfile);
$('#prof-ed-add-cfg')?.addEventListener('click', () => { $('#prof-ed-config').insertAdjacentHTML('beforeend', kvRow()); });
$('#prof-ed-add-device')?.addEventListener('click', () => { $('#prof-ed-devices').insertAdjacentHTML('beforeend', renderDeviceCard('', 'nic', {})); });
$('#profile-editor-dialog')?.addEventListener('click', (e) => {
  if (e.target.classList.contains('kv-del') || e.target.classList.contains('dev-del')) e.target.closest('.kv-row, .device-card').remove();
  if (e.target.classList.contains('draw-add')) e.target.previousElementSibling.insertAdjacentHTML('beforeend', kvRow());
});
$('#prof-ed-devices')?.addEventListener('change', (e) => {
  if (!e.target.classList.contains('dev-type')) return;
  const card = e.target.closest('.device-card');
  card.outerHTML = renderDeviceCard(card.querySelector('.dev-name').value, e.target.value, {});
});
```

- [ ] **Step 5: Run test + syntax.** `cd incus-control && node --test test/profile-ui.test.js && node --check public/app.js`

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/profile-ui.test.js
git commit -m "feat(incus-control): profile editor form (config + devices editor)"
```

---

### Task 4: Full verification + deploy `:v54`

- [ ] **Step 1:** `cd incus-control && node --test && node --check public/app.js server.js` — all pass.
- [ ] **Step 2:** build/push `192.168.1.156:5000/incus-control:v54`.
- [ ] **Step 3:** merge branch to main (finishing-a-development-branch, Option 1), verify tests.
- [ ] **Step 4:** bump `k8s/incus-control/deployment.yaml` `:v53`→`:v54`, push; hard-refresh ArgoCD; confirm `:v54` pod.
- [ ] **Step 5:** update memory: profile forms live → **resource-forms epic COMPLETE** (storage+networks+profiles).

---

## Self-Review

**Spec coverage:** device schemas/forms (Task 1/3), config curated+advanced via instanceConfig reuse (Task 2/3), create-vs-edit (name lock + config merge preserving protected keys — Task 2), devices editor with nic/disk/gpu/proxy + raw (Task 3), schema route, deploy. No per-member (cluster-wide). ✅
**Placeholder scan:** complete code each step. ✅
**Type consistency:** `deviceTypeSchema`/`buildDevice`/`buildDevices`/`validateProfile` defined Task 1, used by route (Task 2), schema served to UI (Task 3). Config reuse: `validateConfigEdit`/`mergeConfig`/`CURATED_KEYS`/`PROTECTED_PREFIXES` (existing) consumed by route + served to UI. Contract `{name,description,cpu,memory,config,devices:[{name,type,values}]}` (create) / same minus name (edit) matches `saveProfile`. ✅
