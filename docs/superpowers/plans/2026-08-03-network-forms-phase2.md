# Network Forms (Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the raw-JSON editor for **managed networks** with per-type forms (bridge/ovn/macvlan/physical), including cluster-aware per-member creation and type immutability. Directly mirrors the storage-pool forms (Phase 1).

**Architecture:** Pure tested `lib/networkForm.js` (schema / config builder / validation / cluster-create plan). Schema served via `GET /api/network-schemas`; `public/app.js` renders forms from it and posts raw values; the route builds config/cluster calls server-side. Profiles unchanged (Phase 3).

**Tech Stack:** Node/Express ESM, `node --test` + `supertest`, vanilla `public/app.js` (string-assertion tests).

## Global Constraints

- No build step. Pure/route logic gets `node --test`/`supertest`; front-end via string-assertion. `app.js` can't import lib — renders from served schema, posts raw values; **all building lives in the tested lib and runs in the route.**
- Incus network body: `name`/`type`/`description` top-level; everything else under `config` (strings; 'true'/'false' for bools).
- `type` is **immutable** after creation (locked on edit). Per-member `parent` (macvlan/physical) is immutable too. Edits merge onto existing config and never send `type`/immutable keys.
- Clustered create needs the per-member **pending** step (`POST /1.0/networks?target=<m>`) for ALL types before the final `POST` — `parent` per-member for macvlan/physical; empty per-member config for bridge/ovn (same as ceph pools). Standalone → single create.
- Admin-gated. Profiles/storage behavior unchanged.
- Deploy target image: `192.168.1.156:5000/incus-control:v53`; manifest `k8s/incus-control/deployment.yaml`.
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Pure network form core (`lib/networkForm.js`)

**Files:**
- Create: `incus-control/lib/networkForm.js`
- Test: `incus-control/test/network-form.test.js`

**Interfaces:** `NETWORK_TYPES`, `networkFormSchema(type)`, `buildNetworkConfig(type, values, opts?)`, `validateNetworkForm(type, values)`, `buildNetworkCluster(type, name, sharedValues, perMember)`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { NETWORK_TYPES, networkFormSchema, buildNetworkConfig, validateNetworkForm, buildNetworkCluster } from '../lib/networkForm.js';

test('schemas exist per type with per-member metadata', () => {
  assert.deepEqual(NETWORK_TYPES, ['bridge', 'ovn', 'macvlan', 'physical']);
  assert.deepEqual(networkFormSchema('macvlan').perMember, ['parent']);
  assert.deepEqual(networkFormSchema('bridge').perMember, []);
  assert.equal(networkFormSchema('nope'), null);
});

test('buildNetworkConfig: top-level name/type/description, rest under config, coerce+omit blanks', () => {
  const b = buildNetworkConfig('bridge', { name: 'br', description: 'd', 'ipv4.address': 'auto', 'ipv4.nat': true, 'ipv6.address': '', 'bridge.mtu': '1500' });
  assert.equal(b.name, 'br'); assert.equal(b.type, 'bridge'); assert.equal(b.description, 'd');
  assert.equal(b.config['ipv4.address'], 'auto');
  assert.equal(b.config['ipv4.nat'], 'true');
  assert.ok(!('ipv6.address' in b.config)); // blank omitted
});

test('buildNetworkConfig edit merges existing + never sends type', () => {
  const existing = { description: 'old', config: { 'ipv4.address': '10.0.0.1/24', 'ipv4.nat': 'true' } };
  const b = buildNetworkConfig('bridge', { description: 'new', 'ipv4.nat': false }, { edit: true, existing });
  assert.equal(b.description, 'new');
  assert.equal(b.config['ipv4.address'], '10.0.0.1/24');  // preserved
  assert.equal(b.config['ipv4.nat'], 'false');            // updated
  assert.ok(!('type' in b) && !('name' in b));
});

test('validateNetworkForm requires name + type-specific keys', () => {
  assert.equal(validateNetworkForm('ovn', { name: 'n', network: 'uplink' }).ok, true);
  assert.equal(validateNetworkForm('ovn', { name: 'n' }).ok, false);          // ovn needs network
  assert.equal(validateNetworkForm('macvlan', { name: 'n' }).ok, false);      // needs parent
  assert.equal(validateNetworkForm('bridge', { name: 'bad name' }).ok, false);
  assert.equal(validateNetworkForm('bridge', { name: 'ok' }).ok, true);
});

test('buildNetworkCluster: macvlan per-member parent + final; bridge pending + final; standalone single', () => {
  const mac = buildNetworkCluster('macvlan', 'm', { mtu: '9000' }, [
    { target: 'n1', values: { parent: 'ens18' } }, { target: 'n2', values: { parent: 'eth0' } },
  ]);
  assert.deepEqual(mac.map((c) => c.target), ['n1', 'n2', null]);
  assert.equal(mac[0].body.config.parent, 'ens18');
  assert.ok(!('parent' in mac[2].body.config));      // final has no per-member key
  assert.equal(mac[2].body.config.mtu, '9000');

  const br = buildNetworkCluster('bridge', 'b', { 'ipv4.address': 'auto' }, [{ target: 'n1', values: {} }, { target: 'n2', values: {} }]);
  assert.deepEqual(br.map((c) => c.target), ['n1', 'n2', null]);   // pending step even with no per-member fields
  assert.deepEqual(br[0].body.config, {});                          // empty pending config
  assert.equal(br[2].body.config['ipv4.address'], 'auto');

  const single = buildNetworkCluster('bridge', 'b', { 'ipv4.address': 'auto' }, []);
  assert.equal(single.length, 1); assert.equal(single[0].target, null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/network-form.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `lib/networkForm.js`**

```js
// Pure managed-network form logic: schema, config building, validation, cluster plan.
// name/type/description are top-level; rest under config (strings). type immutable.

const SCHEMAS = {
  bridge: { perMember: [], fields: [
    { key: 'ipv4.address', label: 'IPv4 address', type: 'text', default: 'auto', help: 'auto | CIDR (10.0.0.1/24) | none' },
    { key: 'ipv4.nat', label: 'IPv4 NAT', type: 'bool', default: true },
    { key: 'ipv6.address', label: 'IPv6 address', type: 'text', help: 'auto | CIDR | none' },
    { key: 'ipv6.nat', label: 'IPv6 NAT', type: 'bool' },
    { key: 'dns.domain', label: 'DNS domain', type: 'text' },
    { key: 'bridge.mtu', label: 'MTU', type: 'number' },
  ] },
  ovn: { perMember: [], fields: [
    { key: 'network', label: 'Uplink network', type: 'text', required: true, help: 'the parent physical/managed uplink' },
    { key: 'ipv4.address', label: 'IPv4 address', type: 'text', default: 'auto' },
    { key: 'ipv4.nat', label: 'IPv4 NAT', type: 'bool', default: true },
    { key: 'ipv6.address', label: 'IPv6 address', type: 'text' },
    { key: 'ipv6.nat', label: 'IPv6 NAT', type: 'bool' },
    { key: 'dns.domain', label: 'DNS domain', type: 'text' },
  ] },
  macvlan: { perMember: ['parent'], fields: [
    { key: 'parent', label: 'Parent interface', type: 'text', required: true, immutable: true, perMember: true, help: 'physical iface, e.g. ens18' },
    { key: 'mtu', label: 'MTU', type: 'number' },
    { key: 'vlan', label: 'VLAN', type: 'number' },
  ] },
  physical: { perMember: ['parent'], fields: [
    { key: 'parent', label: 'Parent interface', type: 'text', required: true, immutable: true, perMember: true },
    { key: 'ipv4.gateway', label: 'IPv4 gateway', type: 'text' },
    { key: 'ipv6.gateway', label: 'IPv6 gateway', type: 'text' },
    { key: 'mtu', label: 'MTU', type: 'number' },
    { key: 'vlan', label: 'VLAN', type: 'number' },
  ] },
};

export const NETWORK_TYPES = ['bridge', 'ovn', 'macvlan', 'physical'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export function networkFormSchema(type) {
  const s = SCHEMAS[type];
  return s ? { type, perMember: s.perMember, fields: s.fields } : null;
}

const coerce = (f, v) => (f.type === 'bool' ? (v ? 'true' : 'false') : String(v));

export function buildNetworkConfig(type, values, opts = {}) {
  const { edit = false, existing = null } = opts;
  const schema = networkFormSchema(type);
  const config = edit && existing ? { ...(existing.config || {}) } : {};
  for (const f of schema.fields) {
    if (edit && f.immutable) continue;
    const v = values[f.key];
    if (v === undefined || v === null || v === '') continue;
    config[f.key] = coerce(f, v);
  }
  const body = { config, description: values.description ?? (existing && existing.description) ?? '' };
  if (!edit) { body.name = values.name; body.type = type; }
  return body;
}

export function validateNetworkForm(type, values) {
  const schema = networkFormSchema(type);
  const errors = [];
  if (!schema) return { ok: false, errors: ['unknown type'] };
  if (!values.name || !NAME_RE.test(values.name)) errors.push('valid name required');
  for (const f of schema.fields) {
    if (f.required && (values[f.key] === undefined || values[f.key] === '')) errors.push(`${f.label} is required`);
  }
  return { ok: errors.length === 0, errors };
}

export function buildNetworkCluster(type, name, sharedValues, perMember = []) {
  const schema = networkFormSchema(type);
  if (!perMember.length) {
    return [{ target: null, body: buildNetworkConfig(type, { name, ...sharedValues }) }];
  }
  const calls = [];
  for (const m of perMember) {
    const cfg = {};
    for (const k of schema.perMember) {
      const v = m.values && m.values[k];
      if (v !== undefined && v !== null && v !== '') cfg[k] = String(v);
    }
    calls.push({ target: m.target, body: { name, type, config: cfg } });
  }
  const finalValues = { ...sharedValues };
  for (const k of schema.perMember) delete finalValues[k];
  calls.push({ target: null, body: buildNetworkConfig(type, { name, ...finalValues }) });
  return calls;
}
```

- [ ] **Step 4: Run test → PASS.** `cd incus-control && node --test test/network-form.test.js`

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/networkForm.js incus-control/test/network-form.test.js
git commit -m "feat(incus-control): pure network form schema/config/cluster logic"
```

---

### Task 2: Client target param + schema route + cluster-aware create/edit

**Files:**
- Modify: `incus-control/lib/incusClient.js` (target-aware `createNetwork`)
- Modify: `incus-control/routes/resourceMgmt.js` (exclude networks from generic POST/PUT; dedicated network create/update + `GET /api/network-schemas`)
- Test: `incus-control/test/network-api.test.js`

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function netClient(calls = []) {
  const client = {
    createNetwork: async (body, target) => { calls.push(['create', target || null, body]); return {}; },
    getNetwork: async () => ({ description: 'old', config: { 'ipv4.address': '10.0.0.1/24', 'ipv4.nat': 'true' } }),
    updateNetwork: async (name, body) => { calls.push(['update', name, body]); return {}; },
    deleteNetwork: async (name) => { calls.push(['delete', name]); return {}; },
  };
  return async () => client;
}
async function seed(calls) {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: netClient(calls) });
  const admin = await loggedInAgent(app);
  const id = (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
  return { app, admin, id };
}

test('schema route serves the network types', async () => {
  const { app } = await makeApp();
  const res = await (await loggedInAgent(app)).get('/api/network-schemas');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.types, ['bridge', 'ovn', 'macvlan', 'physical']);
});

test('clustered bridge create: per-member pending (empty) then final', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.post(`/api/servers/${id}/networks`).send({ type: 'bridge', name: 'br', values: { 'ipv4.address': 'auto', 'ipv4.nat': true }, perMember: [{ target: 'n1', values: {} }, { target: 'n2', values: {} }] });
  assert.equal(res.status, 201);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.deepEqual(creates.map((c) => c[1]), ['n1', 'n2', null]);
  assert.equal(creates[2][2].config['ipv4.address'], 'auto');
});

test('macvlan clustered create carries per-member parent; rollback on failure; validation + gating', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const ok = await admin.post(`/api/servers/${id}/networks`).send({ type: 'macvlan', name: 'm', values: { mtu: '9000' }, perMember: [{ target: 'n1', values: { parent: 'ens18' } }, { target: 'n2', values: { parent: 'eth0' } }] });
  assert.equal(ok.status, 201);
  assert.equal(calls.find((c) => c[1] === 'n1')[2].config.parent, 'ens18');
  // validation: macvlan needs parent (none provided anywhere)
  assert.equal((await admin.post(`/api/servers/${id}/networks`).send({ type: 'macvlan', name: 'm2', values: {} })).status, 400);
  // gating
  const op = await loggedInAgent(app => app, 'pw', 'op');
});

test('edit merges existing config and never sends type', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.put(`/api/servers/${id}/networks/br`).send({ type: 'bridge', description: 'new', values: { 'ipv4.nat': false } });
  assert.equal(res.status, 200);
  const upd = calls.find((c) => c[0] === 'update');
  assert.equal(upd[2].config['ipv4.address'], '10.0.0.1/24');
  assert.equal(upd[2].config['ipv4.nat'], 'false');
  assert.ok(!('type' in upd[2]));
});
```
*(Fix the gating assertion to the storage-test style: create a viewer/operator agent and assert 403 on POST `/networks`.)*

- [ ] **Step 2: Run → fails.** `cd incus-control && node --test test/network-api.test.js`

- [ ] **Step 3: Client target param** — in `incus-control/lib/incusClient.js` replace `createNetwork`:

```js
    createNetwork: (body, target) => call('POST', `/1.0/networks${target ? `?target=${enc(target)}` : ''}`, body),
```

- [ ] **Step 4: Rework `routes/resourceMgmt.js`** — add import:

```js
import { NETWORK_TYPES, networkFormSchema, buildNetworkConfig, validateNetworkForm, buildNetworkCluster } from '../lib/networkForm.js';
```

Change the generic-loop POST/PUT guard to also exclude `networks`:

```js
    if (type !== 'storage-pools' && type !== 'networks') {
      // ...existing generic POST + PUT...
    }
```

Add before `return router;` (alongside the storage-pool routes):

```js
  router.get('/api/network-schemas', asyncHandler(async (_req, res) => {
    const schemas = {};
    for (const t of NETWORK_TYPES) schemas[t] = networkFormSchema(t);
    res.json({ types: NETWORK_TYPES, schemas });
  }));

  router.post('/api/servers/:serverId/networks', admin, asyncHandler(async (req, res) => {
    const { type, name, description = '', values = {}, perMember = [] } = req.body || {};
    if (!NETWORK_TYPES.includes(type)) return res.status(400).json({ error: 'unknown network type' });
    const v = validateNetworkForm(type, { name, ...values });
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const c = await clientFor(req, res); if (!c) return;
    const plan = buildNetworkCluster(type, name, { description, ...values }, Array.isArray(perMember) ? perMember : []);
    try {
      for (const step of plan) await c.createNetwork(step.body, step.target);
    } catch (err) {
      await c.deleteNetwork(name).catch(() => {});
      throw err;
    }
    res.status(201).json({ ok: true, name });
  }));

  router.put('/api/servers/:serverId/networks/:name', admin, asyncHandler(async (req, res) => {
    const { type, description = '', values = {} } = req.body || {};
    if (!NETWORK_TYPES.includes(type)) return res.status(400).json({ error: 'unknown network type' });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getNetwork(req.params.name);
    await c.updateNetwork(req.params.name, buildNetworkConfig(type, { description, ...values }, { edit: true, existing }));
    res.json({ ok: true });
  }));
```

- [ ] **Step 5: Run test + syntax.** `cd incus-control && node --test test/network-api.test.js && node --check routes/resourceMgmt.js lib/incusClient.js`

- [ ] **Step 6: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/routes/resourceMgmt.js incus-control/test/network-api.test.js
git commit -m "feat(incus-control): network schema route + cluster-aware create/edit"
```

---

### Task 3: Front-end network forms

**Files:**
- Modify: `incus-control/public/index.html` (`#network-editor-dialog`)
- Modify: `incus-control/public/app.js` (route Networks New/Edit to the form; render from schema; per-member rows; edit lock; raw toggle)
- Modify: `incus-control/public/styles.css` (reuse; minor)
- Test: `incus-control/test/network-ui.test.js`

**Interfaces:** `openNetworkEditor(mode, name?)`, `renderNetworkFields()`, `saveNetwork()`; dialog id `network-editor-dialog`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('network editor dialog + type picker exist', () => {
  assert.match(html, /id="network-editor-dialog"/);
  assert.match(html, /id="net-ed-type"/);
  assert.match(html, /id="net-ed-fields"/);
  assert.match(html, /id="net-ed-permember"/);
});

test('network form is schema-driven, cluster-aware, routed from the Networks tab', () => {
  assert.match(js, /function openNetworkEditor/);
  assert.match(js, /network-schemas/);
  assert.match(js, /function saveNetwork/);
  assert.match(js, /poolClusterMembers\.map|netClusterMembers\.map/); // per-member from member list
  assert.match(js, /rtab === 'networks'\) return openNetworkEditor\('new'\)/);
  assert.match(js, /type === 'networks'\) return openNetworkEditor\('edit'/);
});
```

- [ ] **Step 2: Run → fails.**

- [ ] **Step 3: Add `#network-editor-dialog` to `index.html`** (adjacent to `#pool-editor-dialog`) — same shape as the pool dialog:

```html
<dialog id="network-editor-dialog">
  <div class="images-head"><h2 id="net-ed-title">New network</h2><span class="spacer"></span></div>
  <div class="snap-row">
    <label>Name <input id="net-ed-name" autocomplete="off" /></label>
    <label>Type <select id="net-ed-type"></select></label>
  </div>
  <label class="pool-ed-desc">Description <input id="net-ed-desc" autocomplete="off" /></label>
  <div id="net-ed-fields" class="pool-ed-fields"></div>
  <div id="net-ed-permember" class="pool-ed-permember"></div>
  <details id="net-ed-raw-wrap" class="pool-ed-raw"><summary>Raw config (advanced)</summary><textarea id="net-ed-raw" spellcheck="false" rows="5"></textarea></details>
  <p id="net-ed-error" class="error"></p>
  <menu><button type="button" id="net-ed-cancel">Cancel</button><button type="button" id="net-ed-save">Save</button></menu>
</dialog>
```

- [ ] **Step 4: Add the form logic to `app.js`** (mirrors the pool editor; reuses `poolClusterMembers` fetch pattern via a shared helper or its own):

```js
let netSchemas = null;
let netEditState = null;
let netClusterMembers = [];

async function ensureNetSchemas() { if (!netSchemas) netSchemas = await api('GET', '/api/network-schemas'); return netSchemas; }

async function openNetworkEditor(mode, name = null) {
  await ensureNetSchemas();
  netClusterMembers = [];
  try { const cl = await api('GET', `/api/servers/${currentServer}/cluster`); if (cl.enabled) netClusterMembers = (cl.members || []).map((m) => m.name); } catch { /* standalone */ }
  let existing = null; let type = netSchemas.types[0];
  if (mode === 'edit') { existing = await api('GET', `/api/servers/${currentServer}/networks/${encodeURIComponent(name)}`); type = existing.type || type; }
  netEditState = { mode, name, type, existing };
  $('#net-ed-title').textContent = mode === 'edit' ? `Edit network ${name}` : 'New network';
  const sel = $('#net-ed-type');
  sel.innerHTML = netSchemas.types.map((t) => `<option value="${t}">${t}</option>`).join('');
  sel.value = type; sel.disabled = mode === 'edit';
  $('#net-ed-name').value = mode === 'edit' ? name : ''; $('#net-ed-name').disabled = mode === 'edit';
  $('#net-ed-desc').value = existing ? (existing.description || '') : '';
  $('#net-ed-error').textContent = '';
  renderNetworkFields();
  $('#network-editor-dialog').showModal();
}

function renderNetworkFields() {
  const { mode, existing } = netEditState;
  const type = $('#net-ed-type').value; netEditState.type = type;
  const schema = netSchemas.schemas[type];
  const cfg = (existing && existing.config) || {};
  const clustered = netClusterMembers.length > 0 && schema.perMember.length > 0;
  const shared = schema.fields.filter((f) => !(clustered && f.perMember));
  $('#net-ed-fields').innerHTML = shared.map((f) => {
    const val = cfg[f.key] ?? (f.default ?? '');
    const locked = mode === 'edit' && f.immutable ? 'disabled' : '';
    if (f.type === 'bool') return `<label class="pool-f"><input type="checkbox" data-nk="${f.key}" ${String(val) === 'true' ? 'checked' : ''} ${locked}/> ${escapeHtml(f.label)}</label>`;
    return `<label class="pool-f"><span>${escapeHtml(f.label)}${f.required ? ' *' : ''}</span><input data-nk="${f.key}" type="${f.type === 'number' ? 'number' : 'text'}" value="${String(val).replace(/"/g, '&quot;')}" placeholder="${(f.help || '').replace(/"/g, '&quot;')}" ${locked}/></label>`;
  }).join('');
  const pm = $('#net-ed-permember');
  if (clustered && mode !== 'edit') {
    pm.innerHTML = `<h4>Per-member (${schema.perMember.join(', ')})</h4>` + netClusterMembers.map((m) => `<div class="snap-row pm-row" data-member="${escapeHtml(m)}"><strong>${escapeHtml(m)}</strong>` + schema.perMember.map((k) => `<label>${k} <input data-pm="${k}" /></label>`).join('') + `</div>`).join('');
  } else { pm.innerHTML = ''; }
}

async function saveNetwork() {
  const { mode, name } = netEditState;
  const type = $('#net-ed-type').value;
  const values = {};
  document.querySelectorAll('#net-ed-fields [data-nk]').forEach((el) => { values[el.dataset.nk] = el.type === 'checkbox' ? el.checked : el.value; });
  const description = $('#net-ed-desc').value;
  try {
    if (mode === 'edit') {
      await api('PUT', `/api/servers/${currentServer}/networks/${encodeURIComponent(name)}`, { type, description, values });
    } else {
      const rows = {};
      document.querySelectorAll('#net-ed-permember .pm-row').forEach((row) => { const mv = {}; row.querySelectorAll('[data-pm]').forEach((el) => { mv[el.dataset.pm] = el.value; }); rows[row.dataset.member] = mv; });
      const perMember = netClusterMembers.map((m) => ({ target: m, values: rows[m] || {} }));
      await api('POST', `/api/servers/${currentServer}/networks`, { type, name: $('#net-ed-name').value, description, values, perMember });
    }
    $('#network-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#net-ed-error').textContent = e.message; }
}
```

Route Networks New/Edit — update `newResource` and `editResource`:

```js
function newResource() {
  if (rtab === 'storage') return openPoolEditor('new');
  if (rtab === 'networks') return openNetworkEditor('new');
  const type = typeForTab(rtab); openResourceEditor(type, 'new', null, RESOURCE_TEMPLATES[type]);
}
async function editResource(type, name) {
  if (type === 'storage-pools') return openPoolEditor('edit', name);
  if (type === 'networks') return openNetworkEditor('edit', name);
  // ...existing profile/raw path...
}
```

Wire controls (near the pool-editor wiring):

```js
$('#net-ed-type')?.addEventListener('change', renderNetworkFields);
$('#net-ed-cancel')?.addEventListener('click', () => $('#network-editor-dialog').close());
$('#net-ed-save')?.addEventListener('click', saveNetwork);
```

- [ ] **Step 5: Run test + syntax.** `cd incus-control && node --test test/network-ui.test.js && node --check public/app.js`

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/network-ui.test.js
git commit -m "feat(incus-control): per-type network forms (create/edit, cluster-aware)"
```

---

### Task 4: Full verification + deploy `:v53`

- [ ] **Step 1:** `cd incus-control && node --test && node --check public/app.js server.js` — all pass.
- [ ] **Step 2:** build/push `192.168.1.156:5000/incus-control:v53`.
- [ ] **Step 3:** merge branch to main (superpowers:finishing-a-development-branch, Option 1), verify tests.
- [ ] **Step 4:** bump `k8s/incus-control/deployment.yaml` `:v52`→`:v53`, push; hard-refresh ArgoCD; confirm `:v53` pod.
- [ ] **Step 5:** update memory (`project_incus_control_panel.md` + MEMORY.md): network forms live; Phase 3 (profiles) remains.

---

## Self-Review

**Spec coverage:** per-type schema/forms (Task 1/3), type immutability (Task 1 + locked picker), cluster per-member pending for all types (Task 1 buildNetworkCluster + Task 2 route), schema route, raw escape hatch, deploy. ✅
**Placeholder scan:** complete code each step; the network-api gating assertion is flagged to match the storage-test style. ✅
**Type consistency:** `networkFormSchema`/`buildNetworkConfig`/`validateNetworkForm`/`buildNetworkCluster` defined Task 1, consumed by the route (Task 2), schema served to UI (Task 3). Contract `{type,name,description,values,perMember}` (create) / `{type,description,values}` (edit) matches `saveNetwork`. `createNetwork(body, target)` defined Task 2. Clustered perMember derived from the member list (fixes the same gap as the storage ceph bug). ✅
