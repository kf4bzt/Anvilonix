# Incus Control — Manage Port Mappings on Existing Containers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** View/add/remove host↔container port mappings (Incus proxy devices) on an existing OCI container.

**Architecture:** A single-entry `proxyDeviceEntry` helper + an exported `instancePorts` that now includes each device's `key`; a `putInstance` Incus method; three operator/authed instance-scoped routes (GET/POST/DELETE ports); a frontend Ports-manager dialog on OCI tiles. Add = PATCH devices (merges/hot-plugs); remove = full-config PUT minus the device.

**Tech Stack:** Node.js/Express ESM, `node:test` + `supertest`, native browser DOM (no build step).

## Global Constraints

- Proxy device shape (from `lib/ports.js`): key `port-<proto>-<host>`, value `{ type:'proxy', listen:'<proto>:0.0.0.0:<host>', connect:'<proto>:127.0.0.1:<container>' }`.
- Ports valid range integers 1–65535; protocol `'udp'` only when exactly `'udp'`, else `'tcp'`.
- Add via `patchInstance(name, { devices: { [key]: device } })` (PATCH merges). Remove via `putInstance(name, {...})` sending `architecture, config, devices (minus key), ephemeral, profiles, description` from the fetched instance (preserve everything else).
- Add/remove target the instance's **own** `devices`; a proxy that exists only in `expanded_devices` (profile-inherited) is not removable → 404.
- Build all DOM from data with `createElement` + `textContent`; `encodeURIComponent` instance names and device keys in URLs.
- Use existing helpers `$` and `api` (throws `Error(json.error)` on non-2xx).

---

### Task 1: `proxyDeviceEntry` helper + `instancePorts` gains `key` (TDD)

**Files:**
- Modify: `incus-control/lib/ports.js`
- Modify: `incus-control/lib/instanceView.js`
- Test: `incus-control/test/ports.test.js`, `incus-control/test/instanceView.test.js`

**Interfaces:**
- Produces: `export function proxyDeviceEntry({host, container, protocol})` → `{ key, device }` (throws on invalid). `export function instancePorts(inst)` → `[{ key, host, container, protocol }]`. Consumed by Task 2's routes.

- [ ] **Step 1: Write failing tests — `test/ports.test.js`** (append)

```js
import { proxyDeviceEntry } from '../lib/ports.js';

test('proxyDeviceEntry builds a single {key, device} for a valid mapping', () => {
  assert.deepEqual(proxyDeviceEntry({ host: 8080, container: 80, protocol: 'tcp' }), {
    key: 'port-tcp-8080',
    device: { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
  });
  assert.equal(proxyDeviceEntry({ host: 53, container: 53, protocol: 'udp' }).key, 'port-udp-53');
});

test('proxyDeviceEntry throws on missing pair and on invalid ports', () => {
  assert.throws(() => proxyDeviceEntry({ host: '', container: '' }), /required/);
  assert.throws(() => proxyDeviceEntry({}), /required/);
  assert.throws(() => proxyDeviceEntry({ host: 70000, container: 80 }), /invalid host port/);
  assert.throws(() => proxyDeviceEntry({ host: 8080, container: 'x' }), /invalid container port/);
});
```

- [ ] **Step 2: Update `test/instanceView.test.js` port assertions to include `key`**

In the test `'parses proxy devices into ports, sorted by host port; ignores non-proxy devices'`, change the expected array to:

```js
  assert.deepEqual(out.ports, [
    { key: 'port-udp-5353', host: '5353', container: '53', protocol: 'udp' },
    { key: 'port-tcp-8080', host: '8080', container: '80', protocol: 'tcp' },
  ]);
```

In the test `'reads proxy devices from expanded_devices when present'`, change the expected array to:

```js
  assert.deepEqual(out.ports, [{ key: 'port-tcp-443', host: '443', container: '8443', protocol: 'tcp' }]);
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `cd incus-control && node --test test/ports.test.js test/instanceView.test.js`
Expected: FAIL — `proxyDeviceEntry` not exported; instanceView port objects lack `key`.

- [ ] **Step 4: Implement `lib/ports.js` — append `proxyDeviceEntry`**

At the end of `incus-control/lib/ports.js`, after `proxyDevicesFromPorts`:

```js
// Build one proxy device (with its key) from a single mapping; throws on invalid input.
export function proxyDeviceEntry({ host, container, protocol } = {}) {
  const devices = proxyDevicesFromPorts([{ host, container, protocol }]);
  const keys = Object.keys(devices);
  if (keys.length === 0) throw new Error('host and container ports are required');
  return { key: keys[0], device: devices[keys[0]] };
}
```

- [ ] **Step 5: Implement `lib/instanceView.js` — export `instancePorts` and add `key`**

In `incus-control/lib/instanceView.js`, change the `instancePorts` function to be exported, iterate entries, and include `key`:

```js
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
```

(Leave `projectInstance` calling `instancePorts(inst)` as before — it now returns entries with `key`.)

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd incus-control && node --test test/ports.test.js test/instanceView.test.js`
Expected: PASS.

- [ ] **Step 7: Run the full suite**

Run: `cd incus-control && npm test`
Expected: all pass. (Only `instanceView.test.js` asserts non-empty `ports` shape; `instances-api.test.js` asserts `ports: []`, unaffected.)

- [ ] **Step 8: Commit**

```bash
cd incus-control
git add lib/ports.js lib/instanceView.js test/ports.test.js test/instanceView.test.js
git commit -m "feat(incus-control): proxyDeviceEntry helper + device key in instancePorts"
```

---

### Task 2: `putInstance` + port-management routes (TDD)

**Files:**
- Modify: `incus-control/lib/incusClient.js`
- Modify: `incus-control/routes/instances.js`
- Test: `incus-control/test/instances-api.test.js`

**Interfaces:**
- Consumes: `proxyDeviceEntry`, `instancePorts` (Task 1); `patchInstance`, `getInstance`, and new `putInstance` on the client.
- Produces: `GET/POST/DELETE …/instances/:name/ports`.

- [ ] **Step 1: Write failing tests — append to `test/instances-api.test.js`**

```js
test('GET ports returns the instance proxy mappings', async () => {
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', devices: { 'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' } } }),
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances/k/ports`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, [{ key: 'port-tcp-8080', host: '8080', container: '80', protocol: 'tcp' }]);
});

test('POST ports adds a proxy device via PATCH; duplicate 409; invalid 400', async () => {
  const calls = [];
  const factory = async () => ({
    getInstance: async () => ({ name: 'k', devices: { 'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' } } }),
    patchInstance: async (n, body) => { calls.push(['patch', n, body]); return {}; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/ports`;

  const ok = await ad.post(base).send({ host: 9090, container: 90, protocol: 'tcp' });
  assert.equal(ok.status, 201);
  assert.deepEqual(calls.at(-1), ['patch', 'k', { devices: { 'port-tcp-9090': { type: 'proxy', listen: 'tcp:0.0.0.0:9090', connect: 'tcp:127.0.0.1:90' } } }]);

  assert.equal((await ad.post(base).send({ host: 8080, container: 80, protocol: 'tcp' })).status, 409); // dup key exists
  assert.equal((await ad.post(base).send({ host: 70000, container: 80 })).status, 400); // invalid
});

test('DELETE ports removes the device via full-config PUT; unknown key 404', async () => {
  let put = null;
  const inst = { name: 'k', architecture: 'x86_64', config: { 'limits.cpu': '2' }, ephemeral: false, profiles: ['default'], description: 'd',
    devices: { 'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' }, root: { type: 'disk' } } };
  const factory = async () => ({
    getInstance: async () => inst,
    putInstance: async (n, body) => { put = body; return {}; },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const base = `/api/servers/${srv.body.id}/instances/k/ports`;

  const ok = await ad.delete(`${base}/port-tcp-8080`);
  assert.equal(ok.status, 200);
  assert.equal('port-tcp-8080' in put.devices, false); // removed
  assert.equal(put.devices.root.type, 'disk');         // other device preserved
  assert.deepEqual(put.config, { 'limits.cpu': '2' });  // config preserved
  assert.equal(put.profiles[0], 'default');

  assert.equal((await ad.delete(`${base}/port-tcp-9999`)).status, 404); // unknown key
});

test('viewer cannot add or remove ports (operator only)', async () => {
  const factory = async () => ({ getInstance: async () => ({ name: 'k', devices: {} }), patchInstance: async () => ({}), putInstance: async () => ({}) });
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }], clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const val = await loggedInAgent(app, 'pw', 'val');
  const base = `/api/servers/${srv.body.id}/instances/k/ports`;
  assert.equal((await val.post(base).send({ host: 80, container: 80 })).status, 403);
  assert.equal((await val.delete(`${base}/port-tcp-80`)).status, 403);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — port routes/`putInstance` not present (404/500).

- [ ] **Step 3: Add `putInstance` to `lib/incusClient.js`**

In `incus-control/lib/incusClient.js`, next to `patchInstance`:

```js
    putInstance: (name, body) => call('PUT', `/1.0/instances/${enc(name)}`, body),
```

- [ ] **Step 4: Add the routes in `routes/instances.js`**

Update the import line for ports and instanceView at the top:

```js
import { proxyDevicesFromPorts, proxyDeviceEntry } from '../lib/ports.js';
import { projectInstance, instancePorts } from '../lib/instanceView.js';
```

Add these three routes inside `instanceRoutes` (e.g. after the existing DELETE instance route, before `return router;`):

```js
  router.get('/api/servers/:serverId/instances/:name/ports', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    res.json(instancePorts(inst));
  }));

  router.post('/api/servers/:serverId/instances/:name/ports', operator, asyncHandler(async (req, res) => {
    let entry;
    try { entry = proxyDeviceEntry(req.body || {}); }
    catch (e) { return res.status(400).json({ error: e.message }); }
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    if (inst && inst.devices && entry.key in inst.devices) {
      return res.status(409).json({ error: 'port mapping already exists' });
    }
    await c.patchInstance(req.params.name, { devices: { [entry.key]: entry.device } });
    res.status(201).json({ ok: true, key: entry.key });
  }));

  router.delete('/api/servers/:serverId/instances/:name/ports/:key', operator, asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const inst = await c.getInstance(req.params.name);
    const devices = (inst && inst.devices) || {};
    const { key } = req.params;
    if (!devices[key] || devices[key].type !== 'proxy') {
      return res.status(404).json({ error: 'port mapping not found' });
    }
    const newDevices = { ...devices };
    delete newDevices[key];
    await c.putInstance(req.params.name, {
      architecture: inst.architecture,
      config: inst.config,
      devices: newDevices,
      ephemeral: inst.ephemeral,
      profiles: inst.profiles,
      description: inst.description,
    });
    res.json({ ok: true });
  }));
```

(`proxyDevicesFromPorts` stays imported — it's still used by `buildCreateSpec`.)

- [ ] **Step 5: Run the API test file, then the full suite**

Run: `cd incus-control && node --test test/instances-api.test.js && npm test`
Expected: new tests PASS; full suite PASS.

- [ ] **Step 6: Commit**

```bash
cd incus-control
git add lib/incusClient.js routes/instances.js test/instances-api.test.js
git commit -m "feat(incus-control): add/remove/list port mappings on an existing instance"
```

---

### Task 3: Ports-manager dialog + OCI tile button

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Modify: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: `GET/POST/DELETE …/instances/:name/ports` (Task 2); existing `$`, `api`, `tile()`, `loadInstances()`.

- [ ] **Step 1: Add the failing static assertion — `test/static.test.js`**

Inside the existing `test('serves the SPA shell at /', …)`, after the `id="users-dialog"` assertion:

```js
  assert.match(res.text, /id="ports-dialog"/);
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — `id="ports-dialog"` not found.

- [ ] **Step 3: Add the `#ports-dialog` markup in `index.html`**

Add immediately after the `#snapshots-dialog` closing `</dialog>`:

```html
  <dialog id="ports-dialog">
    <div class="images-head">
      <h2 id="ports-title">Ports</h2>
      <span class="spacer"></span>
      <button type="button" id="ports-close">Close</button>
    </div>
    <form id="ports-add" class="op-only snap-row">
      <input id="pm-host" type="number" min="1" max="65535" placeholder="host" />
      <input id="pm-container" type="number" min="1" max="65535" placeholder="container" />
      <select id="pm-proto"><option value="tcp">TCP</option><option value="udp">UDP</option></select>
      <button type="submit">Add port</button>
      <span id="ports-error" class="error"></span>
    </form>
    <div class="images-table-wrap">
      <table id="ports-table">
        <thead><tr><th>Host</th><th>Container</th><th>Protocol</th><th></th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
  </dialog>
```

- [ ] **Step 4: Add the OCI-only Ports button in `tile()` (`app.js`)**

In `public/app.js`, in `tile()`, after the `btn('Snapshots', () => openSnapshots(inst.name));` line, add:

```js
  if (inst.category === 'oci') btn('Ports', () => openPorts(inst.name));
```

- [ ] **Step 5: Add the ports-manager functions in `app.js`**

Add this block immediately before the event-wiring section (near the other `$('#...').addEventListener` lines, e.g. just before the `$('#logout')…` wiring):

```js
// --- Port mappings manager (operator) ------------------------------------
let portsInstance = null;

async function openPorts(name) {
  portsInstance = name;
  $('#ports-title').textContent = `Ports — ${name}`;
  $('#ports-error').textContent = '';
  $('#pm-host').value = ''; $('#pm-container').value = ''; $('#pm-proto').value = 'tcp';
  $('#ports-dialog').showModal();
  await loadPorts();
}

async function loadPorts() {
  const tbody = $('#ports-table tbody');
  tbody.replaceChildren();
  let ports;
  try { ports = await api('GET', `/api/servers/${currentServer}/instances/${encodeURIComponent(portsInstance)}/ports`); }
  catch (e) { $('#ports-error').textContent = e.message; return; }
  if (!ports.length) {
    const tr = document.createElement('tr'); const td = document.createElement('td');
    td.colSpan = 4; td.className = 'muted'; td.textContent = 'No port mappings.';
    tr.append(td); tbody.append(tr); return;
  }
  for (const p of ports) {
    const tr = document.createElement('tr');
    for (const v of [p.host, p.container, (p.protocol || '').toUpperCase()]) {
      const td = document.createElement('td'); td.textContent = v; tr.append(td);
    }
    const atd = document.createElement('td');
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'act'; rm.textContent = 'Remove';
    rm.addEventListener('click', () => removePort(p.key));
    atd.append(rm); tr.append(atd);
    tbody.append(tr);
  }
}

async function addPort(e) {
  e.preventDefault();
  const body = { host: $('#pm-host').value.trim(), container: $('#pm-container').value.trim(), protocol: $('#pm-proto').value };
  try {
    await api('POST', `/api/servers/${currentServer}/instances/${encodeURIComponent(portsInstance)}/ports`, body);
    $('#pm-host').value = ''; $('#pm-container').value = ''; $('#pm-proto').value = 'tcp'; $('#ports-error').textContent = '';
    await loadPorts();
    await loadInstances();
  } catch (err) { $('#ports-error').textContent = err.message; }
}

async function removePort(key) {
  if (!confirm(`Remove port mapping "${key}"?`)) return;
  try {
    await api('DELETE', `/api/servers/${currentServer}/instances/${encodeURIComponent(portsInstance)}/ports/${encodeURIComponent(key)}`);
    await loadPorts();
    await loadInstances();
  } catch (e) { alert(e.message); }
}
```

- [ ] **Step 6: Wire the dialog events in `app.js`**

Near the other wirings (e.g. by the `$('#snap-close')…` line), add:

```js
$('#ports-close').addEventListener('click', () => $('#ports-dialog').close());
$('#ports-add').addEventListener('submit', addPort);
```

- [ ] **Step 7: Verify syntax and run tests**

Run: `cd incus-control && node --check public/app.js && node --test test/static.test.js && npm test`
Expected: syntax OK; static test PASS; full suite PASS.

- [ ] **Step 8: Commit**

```bash
cd incus-control
git add public/index.html public/app.js test/static.test.js
git commit -m "feat(incus-control): Ports manager dialog on OCI tiles (view/add/remove)"
```

---

## Deployment (controller, after all tasks pass review)

1. Bump `k8s/incus-control/deployment.yaml` image `:v24` → `:v25`.
2. `podman build -t 192.168.1.156:5000/incus-control:v25 incus-control/`
3. `podman push --tls-verify=false 192.168.1.156:5000/incus-control:v25`
4. Commit the bump; `git push origin main`.
5. ArgoCD hard refresh; wait for deploy to report `:v25`; `kubectl rollout status`.
6. Live-verify: on a running OCI container, add `3001→3001` (appears on the tile + reachable on the host), then remove it (disappears); confirm a viewer has no Ports button.

## Self-Review Notes

- **Spec coverage:** Task 1 = `proxyDeviceEntry` + `instancePorts` key; Task 2 = `putInstance` + GET/POST/DELETE routes; Task 3 = dialog + OCI tile button + static test. Deploy = ship + live-verify.
- **Shape consistency:** `{ key, host, container, protocol }` produced by `instancePorts` (Task 1), returned by GET (Task 2), consumed by `loadPorts`/`removePort` (Task 3). Device key `port-<proto>-<host>` consistent across add (Task 2) and `proxyDeviceEntry` (Task 1).
- **Remove preserves config:** the PUT body carries `config`/`profiles`/etc. from the fetched instance (asserted in Task 2 test).
- **Role gating:** POST/DELETE operator (asserted 403 for viewer); GET any-authed (matches tile view); frontend Ports button in the `op-only` actions row; add-form `op-only`.
- **XSS:** all rows via `createElement`/`textContent`; names + keys `encodeURIComponent`-ed.
