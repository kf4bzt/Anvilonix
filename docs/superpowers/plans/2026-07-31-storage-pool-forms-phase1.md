# Storage Pool Forms (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the raw-JSON editor for **storage pools** with driver-aware forms (btrfs/zfs/lvm/ceph-rbd/dir), including cluster-aware per-member creation and create-vs-edit immutability.

**Architecture:** A pure, unit-tested `lib/storagePoolForm.js` owns the per-driver schema, config building, validation, and the cluster-create plan. The schema is served to the browser via `GET /api/storage-pool-schemas` so `public/app.js` renders forms without duplicating logic; the route builds the actual config/cluster calls server-side from raw form values. Networks/profiles keep the raw editor (Phases 2–3).

**Tech Stack:** Node/Express ESM, `node --test` + `supertest`, vanilla `public/app.js` (string-assertion tests).

## Global Constraints

- No build step. Pure/route logic gets real `node --test`/`supertest`; front-end via string-assertion. `public/app.js` cannot import lib code — it renders from the served schema and posts raw values; **all config/cluster building lives in the tested lib and runs in the route.**
- Incus pool config: `name`/`driver`/`description` are top-level; everything else (`source`, `size`, `zfs.pool_name`, `ceph.osd.pool_name`, …) goes under `config`. Config values are **strings** ('true'/'false' for bools).
- `driver`, `source`, `size` are **immutable after creation** → locked on edit; edits never send immutable keys.
- Cluster local drivers (dir/btrfs/zfs/lvm): `source`/`size` are **per-member** — create is per-member `POST …?target=<m>` (pending) then a final `POST` (cluster-wide). Ceph and standalone: single create.
- Admin-gated (unchanged). Networks/profiles behavior unchanged this phase.
- Deploy target image: `192.168.1.156:5000/incus-control:v50`; manifest `k8s/incus-control/deployment.yaml`.
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Pure storage-pool form core (`lib/storagePoolForm.js`)

**Files:**
- Create: `incus-control/lib/storagePoolForm.js`
- Test: `incus-control/test/storage-pool-form.test.js`

**Interfaces:**
- Produces: `POOL_DRIVERS`, `poolFormSchema(driver)`, `buildPoolConfig(driver, values, opts?)`, `validatePoolForm(driver, values)`, `buildClusterCreate(driver, name, sharedValues, perMember)`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { POOL_DRIVERS, poolFormSchema, buildPoolConfig, validatePoolForm, buildClusterCreate } from '../lib/storagePoolForm.js';

test('schemas exist for all Phase-1 drivers with per-member metadata', () => {
  assert.deepEqual(POOL_DRIVERS, ['dir', 'btrfs', 'zfs', 'lvm', 'ceph']);
  assert.deepEqual(poolFormSchema('btrfs').perMember, ['source', 'size']);
  assert.deepEqual(poolFormSchema('ceph').perMember, []);
  assert.equal(poolFormSchema('nope'), null);
});

test('buildPoolConfig places name/driver/description top-level, rest under config, coerces + omits blanks', () => {
  const b = buildPoolConfig('zfs', { name: 'p1', description: 'd', 'zfs.pool_name': 'tank', 'zfs.clone_copy': true, size: '', source: 'tank/incus' });
  assert.equal(b.name, 'p1'); assert.equal(b.driver, 'zfs'); assert.equal(b.description, 'd');
  assert.equal(b.config['zfs.pool_name'], 'tank');
  assert.equal(b.config['zfs.clone_copy'], 'true'); // bool -> string
  assert.equal(b.config.source, 'tank/incus');
  assert.ok(!('size' in b.config)); // blank omitted
});

test('buildPoolConfig edit merges onto existing config and never touches immutable keys', () => {
  const existing = { description: 'old', config: { source: '/dev/sdb', size: '30GiB', 'btrfs.mount_options': 'compress' } };
  const b = buildPoolConfig('btrfs', { description: 'new', source: '/dev/sdX', 'btrfs.mount_options': 'compress-force' }, { edit: true, existing });
  assert.equal(b.description, 'new');
  assert.equal(b.config.source, '/dev/sdb');            // immutable preserved, not changed
  assert.equal(b.config['btrfs.mount_options'], 'compress-force'); // mutable updated
  assert.ok(!('name' in b) && !('driver' in b));         // not sent on edit
});

test('validatePoolForm enforces name + required driver keys', () => {
  assert.equal(validatePoolForm('ceph', { name: 'c', 'ceph.osd.pool_name': 'incus' }).ok, true);
  assert.equal(validatePoolForm('ceph', { name: 'c' }).ok, false);          // missing required pool name
  assert.equal(validatePoolForm('dir', { name: 'bad name' }).ok, false);    // bad name
  assert.equal(validatePoolForm('dir', { name: 'ok' }).ok, true);
});

test('buildClusterCreate: local driver -> per-member pending + final; ceph/standalone -> single', () => {
  const local = buildClusterCreate('btrfs', 'p', { description: 'd', 'btrfs.mount_options': 'x' }, [
    { target: 'n1', values: { source: '/dev/sda', size: '' } },
    { target: 'n2', values: { source: '/dev/sdb' } },
  ]);
  assert.equal(local.length, 3);
  assert.equal(local[0].target, 'n1'); assert.equal(local[0].body.config.source, '/dev/sda');
  assert.equal(local[2].target, null); // final cluster-wide
  assert.ok(!('source' in local[2].body.config)); // per-member key not in final
  assert.equal(local[2].body.config['btrfs.mount_options'], 'x');

  const single = buildClusterCreate('ceph', 'c', { 'ceph.osd.pool_name': 'incus' }, []);
  assert.equal(single.length, 1); assert.equal(single[0].target, null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/storage-pool-form.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `lib/storagePoolForm.js`**

```js
// Pure storage-pool form logic: schema, config building, validation, cluster plan.
// Incus config values are strings; name/driver/description are top-level, the rest go
// under `config`. driver/source/size are immutable after creation.

const SCHEMAS = {
  dir: { perMember: ['source'], fields: [
    { key: 'source', label: 'Source (host path)', type: 'text', immutable: true, perMember: true, help: 'e.g. an NFS mountpoint; blank = Incus-managed directory' },
  ] },
  btrfs: { perMember: ['source', 'size'], fields: [
    { key: 'source', label: 'Source (device/subvol)', type: 'text', immutable: true, perMember: true, help: 'blank = loop file' },
    { key: 'size', label: 'Size (loop)', type: 'text', immutable: true, perMember: true, help: 'e.g. 30GiB (only when no source)' },
    { key: 'btrfs.mount_options', label: 'Mount options', type: 'text' },
  ] },
  zfs: { perMember: ['source', 'size'], fields: [
    { key: 'source', label: 'Source (zpool/dataset)', type: 'text', immutable: true, perMember: true, help: 'blank = loop file' },
    { key: 'zfs.pool_name', label: 'ZFS pool name', type: 'text', immutable: true },
    { key: 'size', label: 'Size (loop)', type: 'text', immutable: true, perMember: true },
    { key: 'zfs.clone_copy', label: 'Clone copy', type: 'bool' },
  ] },
  lvm: { perMember: ['source', 'size'], fields: [
    { key: 'source', label: 'Source (VG/device)', type: 'text', immutable: true, perMember: true },
    { key: 'lvm.vg_name', label: 'Volume group name', type: 'text', immutable: true },
    { key: 'lvm.thinpool_name', label: 'Thin pool name', type: 'text', immutable: true },
    { key: 'lvm.use_thinpool', label: 'Use thin pool', type: 'bool', immutable: true, default: true },
    { key: 'size', label: 'Size (loop)', type: 'text', immutable: true, perMember: true },
  ] },
  ceph: { perMember: [], fields: [
    { key: 'ceph.cluster_name', label: 'Ceph cluster name', type: 'text', immutable: true, default: 'ceph' },
    { key: 'ceph.osd.pool_name', label: 'OSD pool name', type: 'text', immutable: true, required: true },
    { key: 'ceph.user.name', label: 'Ceph user', type: 'text', immutable: true, default: 'admin' },
    { key: 'ceph.osd.pg_num', label: 'PG num', type: 'number', immutable: true },
    { key: 'ceph.rbd.clone_copy', label: 'RBD clone copy', type: 'bool' },
  ] },
};

export const POOL_DRIVERS = ['dir', 'btrfs', 'zfs', 'lvm', 'ceph'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export function poolFormSchema(driver) {
  const s = SCHEMAS[driver];
  return s ? { driver, perMember: s.perMember, fields: s.fields } : null;
}

function coerce(field, v) {
  if (field.type === 'bool') return v ? 'true' : 'false';
  return String(v);
}

export function buildPoolConfig(driver, values, opts = {}) {
  const { edit = false, existing = null } = opts;
  const schema = poolFormSchema(driver);
  const config = edit && existing ? { ...(existing.config || {}) } : {};
  for (const f of schema.fields) {
    if (edit && f.immutable) continue; // never change immutable keys on edit
    const v = values[f.key];
    if (v === undefined || v === null || v === '') continue; // blank: omit (edit leaves existing)
    config[f.key] = coerce(f, v);
  }
  const body = { config, description: values.description ?? (existing && existing.description) ?? '' };
  if (!edit) { body.name = values.name; body.driver = driver; }
  return body;
}

export function validatePoolForm(driver, values) {
  const schema = poolFormSchema(driver);
  const errors = [];
  if (!schema) return { ok: false, errors: ['unknown driver'] };
  if (!values.name || !NAME_RE.test(values.name)) errors.push('valid name required');
  for (const f of schema.fields) {
    if (f.required && (values[f.key] === undefined || values[f.key] === '')) errors.push(`${f.label} is required`);
  }
  return { ok: errors.length === 0, errors };
}

export function buildClusterCreate(driver, name, sharedValues, perMember = []) {
  const schema = poolFormSchema(driver);
  if (!perMember.length) {
    return [{ target: null, body: buildPoolConfig(driver, { name, ...sharedValues }) }];
  }
  const calls = [];
  for (const m of perMember) {
    const cfg = {};
    for (const k of schema.perMember) {
      const v = m.values && m.values[k];
      if (v !== undefined && v !== null && v !== '') cfg[k] = String(v);
    }
    calls.push({ target: m.target, body: { name, driver, config: cfg } });
  }
  const finalValues = { ...sharedValues };
  for (const k of schema.perMember) delete finalValues[k];
  calls.push({ target: null, body: buildPoolConfig(driver, { name, ...finalValues }) });
  return calls;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/storage-pool-form.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/storagePoolForm.js incus-control/test/storage-pool-form.test.js
git commit -m "feat(incus-control): pure storage-pool form schema/config/cluster logic"
```

---

### Task 2: Client target param + schema route + cluster-aware create/edit

**Files:**
- Modify: `incus-control/lib/incusClient.js` (target-aware `createStoragePool`)
- Modify: `incus-control/routes/resourceMgmt.js` (schemas route; dedicated storage-pool create/update)
- Test: `incus-control/test/storage-pool-api.test.js` (new)

**Interfaces:**
- `createStoragePool(body, target?)` → `POST /1.0/storage-pools[?target=t]`.
- `GET /api/storage-pool-schemas` → `{ drivers, schemas }` (from the lib).
- `POST /api/servers/:serverId/storage-pools` accepts the **form contract**:
  `{ driver, name, description, values, perMember? }`; builds via the lib; single or clustered sequence; rolls back on failure.
- `PUT /api/servers/:serverId/storage-pools/:name` accepts `{ driver, description, values }`; fetches existing, `buildPoolConfig(edit)`, updates.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function poolClient(calls = []) {
  const client = {
    createStoragePool: async (body, target) => { calls.push(['create', target || null, body]); return {}; },
    getStoragePool: async () => ({ description: 'old', config: { source: '/dev/sdb', 'btrfs.mount_options': 'compress' } }),
    updateStoragePool: async (name, body) => { calls.push(['update', name, body]); return {}; },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); return {}; },
  };
  return async () => client;
}
async function seed(calls) {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: poolClient(calls) });
  const admin = await loggedInAgent(app);
  const id = (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
  return { app, admin, id };
}

test('schema route serves the Phase-1 drivers', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/storage-pool-schemas');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.drivers, ['dir', 'btrfs', 'zfs', 'lvm', 'ceph']);
  assert.ok(res.body.schemas.ceph.perMember.length === 0);
});

test('single create builds config and calls createStoragePool once (no target)', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.post(`/api/servers/${id}/storage-pools`).send({ driver: 'ceph', name: 'cephpool', description: 'd', values: { 'ceph.osd.pool_name': 'incus' } });
  assert.equal(res.status, 201);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.equal(creates.length, 1);
  assert.equal(creates[0][1], null);
  assert.equal(creates[0][2].config['ceph.osd.pool_name'], 'incus');
});

test('clustered create issues per-member pending calls then final', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.post(`/api/servers/${id}/storage-pools`).send({
    driver: 'btrfs', name: 'p', description: 'd', values: { 'btrfs.mount_options': 'compress' },
    perMember: [{ target: 'n1', values: { source: '/dev/sda' } }, { target: 'n2', values: { source: '/dev/sdb' } }],
  });
  assert.equal(res.status, 201);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.deepEqual(creates.map((c) => c[1]), ['n1', 'n2', null]); // per-member then final
  assert.equal(creates[0][2].config.source, '/dev/sda');
  assert.ok(!('source' in creates[2][2].config)); // final has no per-member key
});

test('create rolls back (delete) when a step fails; validation + admin gating', async () => {
  const calls = [];
  const client = async () => ({
    createStoragePool: async (_b, target) => { calls.push(['create', target || null]); if (target === 'n2') throw Object.assign(new Error('boom'), { statusCode: 400, expose: true }); },
    deleteStoragePool: async (n) => { calls.push(['delete', n]); },
  });
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }], clientFactory: client });
  const admin = await loggedInAgent(app);
  const id = (await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://h:8443', fingerprint: 'F' })).body.id;
  const res = await admin.post(`/api/servers/${id}/storage-pools`).send({ driver: 'btrfs', name: 'p', values: {}, perMember: [{ target: 'n1', values: { source: '/a' } }, { target: 'n2', values: { source: '/b' } }] });
  assert.equal(res.status >= 400, true);
  assert.ok(calls.some((c) => c[0] === 'delete' && c[1] === 'p')); // rolled back
  // validation
  assert.equal((await admin.post(`/api/servers/${id}/storage-pools`).send({ driver: 'dir', name: 'bad name', values: {} })).status, 400);
  // gating
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${id}/storage-pools`).send({ driver: 'dir', name: 'x', values: {} })).status, 403);
});

test('edit builds a merge that preserves immutable keys', async () => {
  const calls = []; const { admin, id } = await seed(calls);
  const res = await admin.put(`/api/servers/${id}/storage-pools/p`).send({ driver: 'btrfs', description: 'new', values: { 'btrfs.mount_options': 'compress-force', source: '/dev/sdX' } });
  assert.equal(res.status, 200);
  const upd = calls.find((c) => c[0] === 'update');
  assert.equal(upd[2].config.source, '/dev/sdb');            // immutable preserved from existing
  assert.equal(upd[2].config['btrfs.mount_options'], 'compress-force');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/storage-pool-api.test.js`
Expected: FAIL — routes/behavior absent.

- [ ] **Step 3: Add the target param to the client**

In `incus-control/lib/incusClient.js`, replace the `createStoragePool` line with:

```js
    createStoragePool: (body, target) => call('POST', `/1.0/storage-pools${target ? `?target=${enc(target)}` : ''}`, body),
```

- [ ] **Step 4: Rework `routes/resourceMgmt.js` for storage pools**

Add imports at the top:

```js
import { POOL_DRIVERS, poolFormSchema, buildPoolConfig, validatePoolForm, buildClusterCreate } from '../lib/storagePoolForm.js';
```

Change the generic loop so it does **not** register POST/PUT for `storage-pools` (keep GET/DELETE generic for all types). Replace the `for (const [type, ops] …)` body's POST and PUT registrations with a guard:

```js
    if (type !== 'storage-pools') {
      router.post(`/api/servers/:serverId/${type}`, admin, asyncHandler(async (req, res) => {
        const body = req.body || {};
        if (!body.name || typeof body.name !== 'string') return res.status(400).json({ error: 'name required' });
        const c = await clientFor(req, res); if (!c) return;
        await ops.create(c, body);
        res.status(201).json({ ok: true, name: body.name });
      }));
      router.put(`/api/servers/:serverId/${type}/:name`, admin, asyncHandler(async (req, res) => {
        const c = await clientFor(req, res); if (!c) return;
        await ops.update(c, req.params.name, req.body || {});
        res.json({ ok: true });
      }));
    }
```

Then add the schema route + dedicated storage-pool create/update **before `return router;`**:

```js
  // Storage-pool form schema (field metadata; no secrets) — any authenticated user.
  router.get('/api/storage-pool-schemas', asyncHandler(async (_req, res) => {
    const schemas = {};
    for (const d of POOL_DRIVERS) schemas[d] = poolFormSchema(d);
    res.json({ drivers: POOL_DRIVERS, schemas });
  }));

  router.post('/api/servers/:serverId/storage-pools', admin, asyncHandler(async (req, res) => {
    const { driver, name, description = '', values = {}, perMember = [] } = req.body || {};
    if (!POOL_DRIVERS.includes(driver)) return res.status(400).json({ error: 'unknown driver' });
    const v = validatePoolForm(driver, { name, ...values });
    if (!v.ok) return res.status(400).json({ error: v.errors.join('; ') });
    const c = await clientFor(req, res); if (!c) return;
    const plan = buildClusterCreate(driver, name, { description, ...values }, Array.isArray(perMember) ? perMember : []);
    try {
      for (const step of plan) await c.createStoragePool(step.body, step.target);
    } catch (err) {
      await c.deleteStoragePool(name).catch(() => {}); // best-effort rollback of the pending pool
      throw err;
    }
    res.status(201).json({ ok: true, name });
  }));

  router.put('/api/servers/:serverId/storage-pools/:name', admin, asyncHandler(async (req, res) => {
    const { driver, description = '', values = {} } = req.body || {};
    if (!POOL_DRIVERS.includes(driver)) return res.status(400).json({ error: 'unknown driver' });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getStoragePool(req.params.name);
    const body = buildPoolConfig(driver, { description, ...values }, { edit: true, existing });
    await c.updateStoragePool(req.params.name, body);
    res.json({ ok: true });
  }));
```

- [ ] **Step 5: Run test + syntax**

Run: `cd incus-control && node --test test/storage-pool-api.test.js && node --check routes/resourceMgmt.js lib/incusClient.js`
Expected: PASS, no syntax errors.

- [ ] **Step 6: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/routes/resourceMgmt.js incus-control/test/storage-pool-api.test.js
git commit -m "feat(incus-control): storage-pool schema route + cluster-aware create/edit"
```

---

### Task 3: Front-end driver forms

**Files:**
- Modify: `incus-control/public/index.html` (`#pool-editor-dialog`)
- Modify: `incus-control/public/app.js` (route storage New/Edit to the form; render from schema; per-member rows; edit lock; raw toggle)
- Modify: `incus-control/public/styles.css` (reuse; minor)
- Test: `incus-control/test/storage-pool-ui.test.js` (new)

**Interfaces:**
- Consumes: `GET /api/storage-pool-schemas`, `GET /api/servers/:id/cluster`, the new create/edit contract.
- Produces: `openPoolEditor(mode, name?)`, `renderPoolFields()`, `savePool()` in `app.js`; dialog id `pool-editor-dialog`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/storage-pool-ui.test.js`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('storage pool editor dialog + driver picker exist', () => {
  assert.match(html, /id="pool-editor-dialog"/);
  assert.match(html, /id="pool-ed-driver"/);
  assert.match(html, /id="pool-ed-fields"/);
  assert.match(html, /id="pool-ed-permember"/);
});

test('pool form is driver/schema-driven, cluster-aware, and posts the form contract', () => {
  assert.match(js, /function openPoolEditor/);
  assert.match(js, /storage-pool-schemas/);
  assert.match(js, /function savePool/);
  assert.match(js, /perMember/);                 // per-member rows for clustered local drivers
  assert.match(js, /\/cluster`/);                // fetches cluster members
});

test('storage New/Edit route to the form, not the raw JSON editor', () => {
  assert.match(js, /rtab === 'storage'.*openPoolEditor|typeForTab\(rtab\) === 'storage-pools'/s);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/storage-pool-ui.test.js`
Expected: FAIL — dialog/functions absent.

- [ ] **Step 3: Add the dialog to `index.html`** (adjacent to `#resource-editor-dialog`)

```html
<dialog id="pool-editor-dialog">
  <div class="images-head"><h2 id="pool-ed-title">New storage pool</h2><span class="spacer"></span></div>
  <div class="snap-row">
    <label>Name <input id="pool-ed-name" autocomplete="off" /></label>
    <label>Driver <select id="pool-ed-driver"></select></label>
  </div>
  <label class="pool-ed-desc">Description <input id="pool-ed-desc" autocomplete="off" /></label>
  <div id="pool-ed-fields" class="pool-ed-fields"></div>
  <div id="pool-ed-permember" class="pool-ed-permember"></div>
  <details id="pool-ed-raw-wrap" class="pool-ed-raw"><summary>Raw config (advanced)</summary><textarea id="pool-ed-raw" spellcheck="false" rows="5"></textarea></details>
  <p id="pool-ed-error" class="error"></p>
  <menu><button type="button" id="pool-ed-cancel">Cancel</button><button type="button" id="pool-ed-save">Save</button></menu>
</dialog>
```

- [ ] **Step 4: Add the form logic to `app.js`**

```js
let poolSchemas = null;              // { drivers, schemas }
let poolEditState = null;            // { mode, name, driver, existing }
let poolClusterMembers = [];         // member names when clustered

async function ensurePoolSchemas() {
  if (!poolSchemas) poolSchemas = await api('GET', '/api/storage-pool-schemas');
  return poolSchemas;
}

async function openPoolEditor(mode, name = null) {
  await ensurePoolSchemas();
  poolClusterMembers = [];
  try { const cl = await api('GET', `/api/servers/${currentServer}/cluster`); if (cl.enabled) poolClusterMembers = (cl.members || []).map((m) => m.name); } catch { /* standalone */ }
  let existing = null; let driver = poolSchemas.drivers[0];
  if (mode === 'edit') {
    existing = await api('GET', `/api/servers/${currentServer}/storage-pools/${encodeURIComponent(name)}`);
    driver = existing.driver || driver;
  }
  poolEditState = { mode, name, driver, existing };
  $('#pool-ed-title').textContent = mode === 'edit' ? `Edit pool ${name}` : 'New storage pool';
  const sel = $('#pool-ed-driver');
  sel.innerHTML = poolSchemas.drivers.map((d) => `<option value="${d}">${d}</option>`).join('');
  sel.value = driver; sel.disabled = mode === 'edit';           // driver immutable on edit
  $('#pool-ed-name').value = mode === 'edit' ? name : '';
  $('#pool-ed-name').disabled = mode === 'edit';                // name immutable
  $('#pool-ed-desc').value = existing ? (existing.description || '') : '';
  $('#pool-ed-raw').value = '';
  $('#pool-ed-error').textContent = '';
  renderPoolFields();
  $('#pool-editor-dialog').showModal();
}

function renderPoolFields() {
  const { mode, existing } = poolEditState;
  const driver = $('#pool-ed-driver').value;
  poolEditState.driver = driver;
  const schema = poolSchemas.schemas[driver];
  const cfg = (existing && existing.config) || {};
  const clustered = poolClusterMembers.length > 0 && schema.perMember.length > 0;
  // shared (non-per-member) fields
  const shared = schema.fields.filter((f) => !(clustered && f.perMember));
  $('#pool-ed-fields').innerHTML = shared.map((f) => {
    const val = cfg[f.key] ?? (f.default ?? '');
    const locked = mode === 'edit' && f.immutable ? 'disabled' : '';
    if (f.type === 'bool') return `<label class="pool-f"><input type="checkbox" data-pk="${f.key}" ${String(val) === 'true' ? 'checked' : ''} ${locked}/> ${f.label}</label>`;
    return `<label class="pool-f"><span>${f.label}${f.required ? ' *' : ''}</span><input data-pk="${f.key}" type="${f.type === 'number' ? 'number' : 'text'}" value="${String(val).replace(/"/g, '&quot;')}" placeholder="${(f.help || '').replace(/"/g, '&quot;')}" ${locked}/></label>`;
  }).join('');
  // per-member rows (clustered + local driver + create only)
  const pm = $('#pool-ed-permember');
  if (clustered && mode !== 'edit') {
    pm.innerHTML = `<h4>Per-member (${schema.perMember.join(', ')})</h4>` + poolClusterMembers.map((m) => `<div class="snap-row pm-row" data-member="${m}"><strong>${escapeHtml(m)}</strong>` + schema.perMember.map((k) => `<label>${k} <input data-pm="${k}" data-member="${escapeHtml(m)}" /></label>`).join('') + `</div>`).join('');
  } else { pm.innerHTML = ''; }
}

async function savePool() {
  const { mode, name, existing } = poolEditState;
  const driver = $('#pool-ed-driver').value;
  const values = {};
  document.querySelectorAll('#pool-ed-fields [data-pk]').forEach((el) => { values[el.dataset.pk] = el.type === 'checkbox' ? el.checked : el.value; });
  const description = $('#pool-ed-desc').value;
  try {
    if (mode === 'edit') {
      await api('PUT', `/api/servers/${currentServer}/storage-pools/${encodeURIComponent(name)}`, { driver, description, values });
    } else {
      const perMember = [];
      document.querySelectorAll('#pool-ed-permember .pm-row').forEach((row) => {
        const mv = {}; row.querySelectorAll('[data-pm]').forEach((el) => { mv[el.dataset.pm] = el.value; });
        perMember.push({ target: row.dataset.member, values: mv });
      });
      await api('POST', `/api/servers/${currentServer}/storage-pools`, { driver, name: $('#pool-ed-name').value, description, values, perMember });
    }
    $('#pool-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#pool-ed-error').textContent = e.message; }
}
```

Route storage New/Edit to the form — update `newResource` and `editResource`:

```js
function newResource() {
  if (rtab === 'storage') return openPoolEditor('new');
  const type = typeForTab(rtab); openResourceEditor(type, 'new', null, RESOURCE_TEMPLATES[type]);
}
async function editResource(type, name) {
  if (type === 'storage-pools') return openPoolEditor('edit', name);
  let obj;
  try { obj = await api('GET', `/api/servers/${currentServer}/${type}/${encodeURIComponent(name)}`); }
  catch (e) { alert(e.message); return; }
  const edit = { description: obj.description || '', config: obj.config || {} };
  if (type === 'profiles') edit.devices = obj.devices || {};
  openResourceEditor(type, 'edit', name, edit);
}
```

Wire the dialog controls (near the other resource wiring):

```js
$('#pool-ed-driver')?.addEventListener('change', renderPoolFields);
$('#pool-ed-cancel')?.addEventListener('click', () => $('#pool-editor-dialog').close());
$('#pool-ed-save')?.addEventListener('click', savePool);
```

- [ ] **Step 5: Run test + syntax**

Run: `cd incus-control && node --test test/storage-pool-ui.test.js && node --check public/app.js`
Expected: PASS, no syntax errors.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/storage-pool-ui.test.js
git commit -m "feat(incus-control): driver-aware storage pool forms (create/edit, cluster-aware)"
```

---

### Task 4: Full verification + deploy `:v50`

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Full suite + syntax**

Run: `cd incus-control && node --test && node --check public/app.js server.js`
Expected: all pass; no syntax errors.

- [ ] **Step 2: Build + push image**

```bash
cd /home/kf4bzt/homelab
podman build -t 192.168.1.156:5000/incus-control:v50 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v50
```

- [ ] **Step 3: Merge branch to main**

Use superpowers:finishing-a-development-branch (Option 1: merge locally), verifying tests on the merged result.

- [ ] **Step 4: Bump manifest + push**

`:v49` → `:v50` in `k8s/incus-control/deployment.yaml`; commit and push main; hard-refresh ArgoCD and confirm the `:v50` pod.

- [ ] **Step 5: Update memory**

Record Storage Pool Forms (`:v50`) in `project_incus_control_panel.md` + MEMORY.md; note Phase 2 (networks) and Phase 3 (profiles) remain.

---

## Self-Review

**Spec coverage:** per-driver schema/forms (Task 1/3), create-vs-edit immutability (Task 1 buildPoolConfig + Task 3 locked fields), cluster per-member creation + rollback (Task 1 buildClusterCreate + Task 2 route), reuse of admin CRUD, raw escape hatch (Task 3 details), deploy (Task 4). Networks/profiles untouched. ✅

**Placeholder scan:** complete code in every step; no TBD. ✅

**Type consistency:** `poolFormSchema`/`buildPoolConfig`/`validatePoolForm`/`buildClusterCreate` signatures defined in Task 1 and consumed identically by the route (Task 2) and served to the UI (Task 3). Route contract `{driver,name,description,values,perMember}` (create) and `{driver,description,values}` (edit) matches what `savePool` posts. `createStoragePool(body, target)` defined Task 2, used in the route's plan execution. ✅
