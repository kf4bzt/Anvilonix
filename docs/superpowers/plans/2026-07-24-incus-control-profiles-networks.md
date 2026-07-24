# Incus Control — Profiles & Networks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Select profiles (multiple) + a network on create; change profiles and add/remove NICs on existing instances.

**Architecture:** A pure `lib/nic.js` (build a NIC device from a network; parse an instance's NICs); operator routes for net-config/profiles/nics + a create-route network branch; a create-dialog Profiles/Network picker; a consolidated Config dialog on every tile.

**Tech Stack:** Node.js/Express ESM, `node:test` + `supertest`, native browser DOM (no build step).

## Global Constraints

- NIC shape: **managed** network → `{type:'nic', network:<name>, name:<if>}`; **unmanaged bridge** → `{type:'nic', nictype:'bridged', parent:<name>, name:<if>}`; anything else → throw (not attachable). Attachable filter (frontend): `managed || type==='bridge'`.
- Profiles: `PATCH {profiles:[...]}` replaces. NIC add: `PATCH {devices:{[name]:nic}}`. NIC remove: full-config PUT (`architecture, config, devices(minus key), ephemeral, profiles, description`).
- NIC add/remove target the instance's **own** devices; a profile-inherited NIC is shown but not removable.
- All routes operator-gated. Interface/device-key name must match `/^[A-Za-z0-9._-]+$/`.
- Build DOM via `createElement`/`textContent`; `encodeURIComponent` instance name + NIC key in URLs. Reuse `$`, `api`.

---

### Task 1: `lib/nic.js` — NIC builder + parser (TDD)

**Files:**
- Create: `incus-control/lib/nic.js`
- Test: `incus-control/test/nic.test.js`

**Interfaces:**
- Produces: `nicDeviceFor(network, ifname)` → nic device (throws if not attachable); `instanceNics(inst)` → `[{key, network, name, inherited}]`.

- [ ] **Step 1: Write the failing test — `test/nic.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nicDeviceFor, instanceNics } from '../lib/nic.js';

test('nicDeviceFor builds a managed-network nic', () => {
  assert.deepEqual(nicDeviceFor({ name: 'mgd', type: 'ovn', managed: true }, 'eth0'),
    { type: 'nic', name: 'eth0', network: 'mgd' });
});

test('nicDeviceFor builds an unmanaged-bridge nic (nictype+parent)', () => {
  assert.deepEqual(nicDeviceFor({ name: 'br0', type: 'bridge', managed: false }, 'eth1'),
    { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' });
});

test('nicDeviceFor defaults the interface name to eth0 and rejects non-attachable', () => {
  assert.equal(nicDeviceFor({ name: 'br0', type: 'bridge' }).name, 'eth0');
  assert.throws(() => nicDeviceFor({ name: 'ens3', type: 'physical', managed: false }), /not attachable/);
  assert.throws(() => nicDeviceFor({ name: 'lo', type: 'loopback' }), /not attachable/);
});

test('instanceNics parses nics, marks inherited, ignores non-nic devices', () => {
  const inst = {
    devices: { eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' }, root: { type: 'disk' } },
    expanded_devices: {
      eth0: { type: 'nic', name: 'eth0', nictype: 'bridged', parent: 'br0' }, // from a profile
      eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' }, // instance-local
      root: { type: 'disk' },
    },
  };
  assert.deepEqual(instanceNics(inst), [
    { key: 'eth0', network: 'br0', name: 'eth0', inherited: true },
    { key: 'eth1', network: 'br0', name: 'eth1', inherited: false },
  ]);
});

test('instanceNics reads managed nic network key and empty when none', () => {
  assert.deepEqual(instanceNics({ expanded_devices: { eth0: { type: 'nic', name: 'eth0', network: 'mgd' } }, devices: {} }),
    [{ key: 'eth0', network: 'mgd', name: 'eth0', inherited: true }]);
  assert.deepEqual(instanceNics({ devices: {} }), []);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/nic.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `incus-control/lib/nic.js`**

```js
// Build an Incus `nic` device attaching an instance to a network, and parse an instance's nics.

// Attach only to managed networks or (unmanaged) bridges; physical/loopback are not offered.
export function nicDeviceFor(network, ifname) {
  const name = ifname || 'eth0';
  const dev = { type: 'nic', name };
  if (network && network.managed) dev.network = network.name;
  else if (network && network.type === 'bridge') { dev.nictype = 'bridged'; dev.parent = network.name; }
  else throw new Error(`network '${network && network.name}' is not attachable (managed or bridge only)`);
  return dev;
}

export function instanceNics(inst) {
  const own = (inst && inst.devices) || {};
  const all = (inst && (inst.expanded_devices || inst.devices)) || {};
  const nics = [];
  for (const [key, dev] of Object.entries(all)) {
    if (!dev || dev.type !== 'nic') continue;
    nics.push({ key, network: dev.network || dev.parent || '', name: dev.name || key, inherited: !(key in own) });
  }
  return nics;
}
```

- [ ] **Step 4: Run to verify it passes; then the full suite**

Run: `cd incus-control && node --test test/nic.test.js && npm test`
Expected: PASS; full suite PASS.

- [ ] **Step 5: Commit**

```bash
cd incus-control
git add lib/nic.js test/nic.test.js
git commit -m "feat(incus-control): nicDeviceFor + instanceNics helpers"
```

---

### Task 2: Backend routes — net-config, profiles, NICs, create network (TDD)

**Files:**
- Modify: `incus-control/routes/instances.js`
- Test: `incus-control/test/instances-api.test.js`

**Interfaces:**
- Consumes: `nicDeviceFor`, `instanceNics` (Task 1); client `getNetwork`, `patchInstance`, `putInstance`, `getInstance`.
- Produces: `GET/PUT/POST/DELETE` net-config/profiles/nics routes; create honors `body.network`.

- [ ] **Step 1: Write failing tests — append to `test/instances-api.test.js`**

```js
test('GET net-config returns profiles + parsed nics', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', profiles: ['default'], devices: { eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' } }, expanded_devices: { eth0: { type: 'nic', name: 'eth0', nictype: 'bridged', parent: 'br0' }, eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' } } }) });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/net-config`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.profiles, ['default']);
  assert.equal(res.body.nics.length, 2);
  assert.equal(res.body.nics.find((n) => n.key === 'eth0').inherited, true);
});

test('PUT profiles patches the instance; invalid 400', async () => {
  const calls = [];
  const factory = async () => ({ patchInstance: async (n, b) => { calls.push(b); return {}; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/profiles`;
  assert.equal((await ad.put(base).send({ profiles: ['default', 'bridgeprofile'] })).status, 200);
  assert.deepEqual(calls.at(-1), { profiles: ['default', 'bridgeprofile'] });
  assert.equal((await ad.put(base).send({ profiles: [] })).status, 400);
  assert.equal((await ad.put(base).send({ profiles: 'x' })).status, 400);
});

test('POST nics adds a nic; dup 409; bad network 400; bad name 400', async () => {
  const calls = [];
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', devices: { eth0: { type: 'nic', name: 'eth0' } } }),
    getNetwork: async (n) => (n === 'br0' ? { name: 'br0', type: 'bridge', managed: false } : (() => { const e = new Error('not found'); e.statusCode = 404; throw e; })()),
    patchInstance: async (nm, b) => { calls.push(b); return {}; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/nics`;
  const ok = await ad.post(base).send({ network: 'br0', name: 'eth1' });
  assert.equal(ok.status, 201);
  assert.deepEqual(calls.at(-1), { devices: { eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' } } });
  assert.equal((await ad.post(base).send({ network: 'br0', name: 'eth0' })).status, 409); // dup interface
  assert.equal((await ad.post(base).send({ network: 'nope', name: 'eth2' })).status, 400); // unknown network
  assert.equal((await ad.post(base).send({ network: 'br0', name: 'bad name' })).status, 400); // bad iface
});

test('DELETE nics removes via full-config PUT; unknown 404', async () => {
  let put = null;
  const inst = { name: 'k', architecture: 'x86_64', config: { 'limits.cpu': '2' }, ephemeral: false, profiles: ['default'], description: 'd',
    devices: { eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' }, root: { type: 'disk' } } };
  const factory = async () => ({ getInstance: async () => inst, putInstance: async (n, b) => { put = b; return {}; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/nics`;
  assert.equal((await ad.delete(`${base}/eth1`)).status, 200);
  assert.equal('eth1' in put.devices, false);
  assert.equal(put.devices.root.type, 'disk');
  assert.deepEqual(put.profiles, ['default']);
  assert.equal((await ad.delete(`${base}/eth9`)).status, 404);
});

test('create honors profiles + network (adds eth0 nic)', async () => {
  let captured = null;
  const factory = async () => ({
    getNetwork: async () => ({ name: 'br0', type: 'bridge', managed: false }),
    createInstance: async (spec) => { captured = spec; return { status: 'Success' }; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'web', image: 'debian/12', type: 'container', profiles: ['default', 'bridgeprofile'], network: 'br0' });
  assert.equal(res.status, 201);
  assert.deepEqual(captured.profiles, ['default', 'bridgeprofile']);
  assert.deepEqual(captured.devices.eth0, { type: 'nic', name: 'eth0', nictype: 'bridged', parent: 'br0' });
});

test('viewer cannot change profiles or nics (operator only)', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', devices: {} }), patchInstance: async () => ({}), putInstance: async () => ({}), getNetwork: async () => ({ name: 'br0', type: 'bridge' }) });
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }], clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const b = `/api/servers/${srv.body.id}/instances/k`;
  assert.equal((await val.put(`${b}/profiles`).send({ profiles: ['default'] })).status, 403);
  assert.equal((await val.post(`${b}/nics`).send({ network: 'br0' })).status, 403);
  assert.equal((await val.delete(`${b}/nics/eth1`)).status, 403);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — routes not present / create ignores network.

- [ ] **Step 3: Add the import and routes — `routes/instances.js`**

Add to the imports at the top:

```js
import { nicDeviceFor, instanceNics } from '../lib/nic.js';
```

Add these routes inside `instanceRoutes` (after the log routes, before `return router;`):

```js
  router.get('/api/servers/:serverId/instances/:name/net-config', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    res.json({ profiles: (inst && inst.profiles) || [], nics: instanceNics(inst) });
  }));

  router.put('/api/servers/:serverId/instances/:name/profiles', operator, asyncHandler(async (req, res) => {
    const { profiles } = req.body || {};
    if (!Array.isArray(profiles) || !profiles.length || !profiles.every((p) => typeof p === 'string' && p)) {
      return res.status(400).json({ error: 'profiles must be a non-empty array of names' });
    }
    const c = await clientFor(req, res); if (!c) return;
    await c.patchInstance(req.params.name, { profiles });
    res.json({ ok: true });
  }));

  router.post('/api/servers/:serverId/instances/:name/nics', operator, asyncHandler(async (req, res) => {
    const { network } = req.body || {};
    const name = (req.body && req.body.name) || 'eth0';
    if (!network || !LOG_SOURCE_RE.test(name)) return res.status(400).json({ error: 'invalid interface or network' });
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    if (inst && inst.devices && name in inst.devices) return res.status(409).json({ error: 'interface already exists' });
    let net;
    try { net = await c.getNetwork(network); } catch { return res.status(400).json({ error: 'unknown network' }); }
    let device;
    try { device = nicDeviceFor(net, name); } catch (e) { return res.status(400).json({ error: e.message }); }
    await c.patchInstance(req.params.name, { devices: { [name]: device } });
    res.status(201).json({ ok: true, key: name });
  }));

  router.delete('/api/servers/:serverId/instances/:name/nics/:key', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    const devices = (inst && inst.devices) || {};
    const { key } = req.params;
    if (!devices[key] || devices[key].type !== 'nic') return res.status(404).json({ error: 'interface not found' });
    const newDevices = { ...devices };
    delete newDevices[key];
    await c.putInstance(req.params.name, {
      architecture: inst.architecture, config: inst.config, devices: newDevices,
      ephemeral: inst.ephemeral, profiles: inst.profiles, description: inst.description,
    });
    res.json({ ok: true });
  }));
```

(`LOG_SOURCE_RE = /^[A-Za-z0-9._-]+$/` already exists near the top of the file from the logs feature — reuse it for the interface name.)

- [ ] **Step 4: Wire `body.network` into the create route — `routes/instances.js`**

In the `POST /api/servers/:serverId/instances` handler, after `const c = await clientFor(req, res); if (!c) return;` and before `await c.createInstance(spec);`, add:

```js
    if (body.network) {
      let net;
      try { net = await c.getNetwork(body.network); } catch { return res.status(400).json({ error: 'unknown network' }); }
      try { spec.devices = { ...(spec.devices || {}), eth0: nicDeviceFor(net, 'eth0') }; }
      catch (e) { return res.status(400).json({ error: e.message }); }
    }
```

(`spec.profiles` is already set by `buildCreateSpec` from `body.profiles`.)

- [ ] **Step 5: Run the API test file, then the full suite**

Run: `cd incus-control && node --test test/instances-api.test.js && npm test`
Expected: new tests PASS; full suite PASS.

- [ ] **Step 6: Commit**

```bash
cd incus-control
git add routes/instances.js test/instances-api.test.js
git commit -m "feat(incus-control): net-config/profiles/nics routes + create network attach"
```

---

### Task 3: Create dialog — Profiles + Network pickers

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/public/styles.css`
- Modify: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: `GET …/resources`; the create submit (`body.profiles`, `body.network`).

- [ ] **Step 1: Add the failing static assertion — `test/static.test.js`**

After the `id="logs-follow-btn"` assertion:

```js
  assert.match(res.text, /id="c-profiles"/);
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — `id="c-profiles"` not found.

- [ ] **Step 3: Add markup in `#create-form` — `index.html`**

Immediately before the `<menu>` (Cancel/Create) in `#create-form`, add:

```html
      <label>Profiles</label>
      <div id="c-profiles" class="c-profiles"></div>
      <label>Network <select id="c-network"></select></label>
```

- [ ] **Step 4: Add the CSS — `styles.css`**

Append:

```css
.c-profiles { display:flex; flex-wrap:wrap; gap:.6rem; margin:.2rem 0 .4rem; }
.c-prof { display:inline-flex; align-items:center; gap:.25rem; }
#config-dialog { width: min(680px, 94vw); }
#config-dialog h3 { color:var(--neon2); margin:.7rem 0 .3rem; }
```

- [ ] **Step 5: Add `populateCreateOptions()` and call it on every create-open path — `app.js`**

Add this function just before the create submit handler:

```js
async function populateCreateOptions() {
  const profBox = $('#c-profiles'); const netSel = $('#c-network');
  profBox.replaceChildren(); netSel.replaceChildren();
  const blank = document.createElement('option'); blank.value = ''; blank.textContent = '(from profile)'; netSel.append(blank);
  let res;
  try { res = await api('GET', `/api/servers/${currentServer}/resources`); } catch { return; }
  for (const p of (res.profiles || [])) {
    const label = document.createElement('label'); label.className = 'c-prof';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = p.name; if (p.name === 'default') cb.checked = true;
    label.append(cb, document.createTextNode(' ' + p.name)); profBox.append(label);
  }
  for (const n of (res.networks || [])) {
    if (!(n.managed || n.type === 'bridge')) continue;
    const o = document.createElement('option'); o.value = n.name; o.textContent = n.name; netSel.append(o);
  }
}
```

In each of the three create-open paths — `pickRemote`, `pickLocal`, and the `#new-instance` click handler — add `populateCreateOptions();` on the line immediately after their `applySourceMode();` call (fire-and-forget; the dialog opens immediately and options fill in).

- [ ] **Step 6: Send `profiles` + `network` on submit — `app.js`**

In the `#create-form` submit handler, immediately before the `try {` block, add:

```js
  const profiles = [...document.querySelectorAll('#c-profiles input:checked')].map((c) => c.value);
  if (profiles.length) body.profiles = profiles;
  if ($('#c-network').value) body.network = $('#c-network').value;
```

- [ ] **Step 7: Verify syntax and run tests**

Run: `cd incus-control && node --check public/app.js && node --test test/static.test.js && npm test`
Expected: syntax OK; static test PASS; full suite PASS.

- [ ] **Step 8: Commit**

```bash
cd incus-control
git add public/index.html public/app.js public/styles.css test/static.test.js
git commit -m "feat(incus-control): create dialog profiles multi-select + network picker"
```

---

### Task 4: Config manager dialog (profiles + NICs) on every tile

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: `GET …/resources`, `GET …/net-config`, `PUT …/profiles`, `POST …/nics`, `DELETE …/nics/:key`.

- [ ] **Step 1: Add the failing static assertion — `test/static.test.js`**

After the `id="c-profiles"` assertion:

```js
  assert.match(res.text, /id="config-dialog"/);
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — `id="config-dialog"` not found.

- [ ] **Step 3: Add the `#config-dialog` markup — `index.html`**

Add after the `#logs-dialog` closing `</dialog>`:

```html
  <dialog id="config-dialog">
    <div class="images-head">
      <h2 id="config-title">Config</h2>
      <span class="spacer"></span>
      <button type="button" id="config-close">Close</button>
    </div>
    <h3>Profiles</h3>
    <div id="cfg-profiles" class="c-profiles"></div>
    <div class="snap-row">
      <button type="button" id="cfg-save-profiles">Save profiles</button>
      <span id="cfg-prof-error" class="error"></span>
    </div>
    <h3>Networks</h3>
    <div class="images-table-wrap">
      <table id="cfg-nics"><thead><tr><th>Interface</th><th>Network</th><th></th></tr></thead><tbody></tbody></table>
    </div>
    <form id="cfg-nic-add" class="snap-row">
      <select id="cfg-nic-net"></select>
      <input id="cfg-nic-name" placeholder="eth1" />
      <button type="submit">Add NIC</button>
      <span id="cfg-nic-error" class="error"></span>
    </form>
  </dialog>
```

- [ ] **Step 4: Add the Config button in `tile()` — `app.js`**

After the `btn('Logs', () => openLogs(inst.name));` line in `tile()`, add:

```js
  btn('Config', () => openConfig(inst.name));
```

- [ ] **Step 5: Add the config functions — `app.js`**

Add before the event-wiring section:

```js
// --- Instance config: profiles + network interfaces (operator) ------------
let configInstance = null;

async function openConfig(name) {
  configInstance = name;
  $('#config-title').textContent = `Config — ${name}`;
  $('#cfg-prof-error').textContent = ''; $('#cfg-nic-error').textContent = '';
  $('#config-dialog').showModal();
  await loadConfig();
}

function attachableNets(networks) { return (networks || []).filter((n) => n.managed || n.type === 'bridge'); }

async function loadConfig() {
  const [resources, cfg] = await Promise.all([
    api('GET', `/api/servers/${currentServer}/resources`).catch(() => ({ profiles: [], networks: [] })),
    api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/net-config`).catch((e) => { $('#cfg-prof-error').textContent = e.message; return { profiles: [], nics: [] }; }),
  ]);
  const current = new Set(cfg.profiles || []);
  const pb = $('#cfg-profiles'); pb.replaceChildren();
  for (const p of (resources.profiles || [])) {
    const label = document.createElement('label'); label.className = 'c-prof';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = p.name; if (current.has(p.name)) cb.checked = true;
    label.append(cb, document.createTextNode(' ' + p.name)); pb.append(label);
  }
  const ns = $('#cfg-nic-net'); ns.replaceChildren();
  for (const n of attachableNets(resources.networks)) { const o = document.createElement('option'); o.value = n.name; o.textContent = n.name; ns.append(o); }
  const tb = $('#cfg-nics tbody'); tb.replaceChildren();
  if (!(cfg.nics || []).length) {
    const tr = document.createElement('tr'); const td = document.createElement('td'); td.colSpan = 3; td.className = 'muted'; td.textContent = 'No network interfaces.'; tr.append(td); tb.append(tr);
  }
  for (const nic of (cfg.nics || [])) {
    const tr = document.createElement('tr');
    for (const v of [nic.name, nic.network]) { const td = document.createElement('td'); td.textContent = v; tr.append(td); }
    const atd = document.createElement('td');
    if (nic.inherited) { atd.className = 'muted'; atd.textContent = '(profile)'; }
    else { const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'act'; rm.textContent = 'Remove'; rm.addEventListener('click', () => removeNic(nic.key)); atd.append(rm); }
    tr.append(atd); tb.append(tr);
  }
}

async function saveProfiles() {
  const profiles = [...document.querySelectorAll('#cfg-profiles input:checked')].map((c) => c.value);
  try {
    await api('PUT', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/profiles`, { profiles });
    $('#cfg-prof-error').textContent = '';
    await loadConfig(); await loadInstances();
  } catch (e) { $('#cfg-prof-error').textContent = e.message; }
}

async function addNic(e) {
  e.preventDefault();
  const body = { network: $('#cfg-nic-net').value, name: $('#cfg-nic-name').value.trim() || undefined };
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/nics`, body);
    $('#cfg-nic-name').value = ''; $('#cfg-nic-error').textContent = '';
    await loadConfig(); await loadInstances();
  } catch (e2) { $('#cfg-nic-error').textContent = e2.message; }
}

async function removeNic(key) {
  if (!confirm(`Remove interface "${key}"?`)) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(configInstance)}/nics/${encodeURIComponent(key)}`);
    await loadConfig(); await loadInstances();
  } catch (e) { alert(e.message); }
}
```

- [ ] **Step 6: Wire the events — `app.js`**

Near the other wirings, add:

```js
$('#config-close').addEventListener('click', () => $('#config-dialog').close());
$('#cfg-save-profiles').addEventListener('click', saveProfiles);
$('#cfg-nic-add').addEventListener('submit', addNic);
```

- [ ] **Step 7: Verify syntax and run tests**

Run: `cd incus-control && node --check public/app.js && node --test test/static.test.js && npm test`
Expected: syntax OK; static test PASS; full suite PASS.

- [ ] **Step 8: Commit**

```bash
cd incus-control
git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): Config dialog — profiles + NIC add/remove per instance"
```

---

## Deployment (controller, after all tasks pass review)

1. Bump `k8s/incus-control/deployment.yaml` image `:v28` → `:v29`.
2. `podman build -t 192.168.1.156:5000/incus-control:v29 incus-control/`
3. `podman push --tls-verify=false 192.168.1.156:5000/incus-control:v29`
4. Commit the bump; `git push origin main`.
5. ArgoCD hard refresh; wait for deploy to report `:v29`; `kubectl rollout status`.
6. Live-verify: create with `bridgeprofile` + `br0` (spec has profiles + eth0 nic); on an existing instance, add `bridgeprofile` via Config → Save profiles, add a second NIC on `br0`, then remove it; confirm a viewer has no Config button.

## Self-Review Notes

- **Spec coverage:** Task 1 = nic helpers; Task 2 = routes + create network; Task 3 = create pickers; Task 4 = Config dialog. Deploy = ship + live-verify.
- **Shape consistency:** `nicDeviceFor` output identical across create (eth0) and POST nics; `instanceNics` `{key,network,name,inherited}` consumed by net-config + the Config table.
- **Reuse:** `LOG_SOURCE_RE` for the interface-name guard; `GET …/resources` for both pickers; full-config PUT for NIC removal (mirrors port removal).
- **Gating:** all mutations operator; Config button in the `op-only` actions row.
