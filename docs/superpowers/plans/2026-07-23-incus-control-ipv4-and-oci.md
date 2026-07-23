# Incus Control — IPv4 Column + OCI/Docker Containers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show each running instance's IPv4 in the table, and allow creating Docker/OCI containers via a Source selector in the create dialog.

**Architecture:** A pure `instanceIPv4` extractor; `listInstances` switches to `recursion=2` so state is available; the list route returns a slim `{name,type,status,ipv4}`; `buildCreateSpec` gains an OCI source branch; the frontend adds an IPv4 column and a Source/registry control.

**Tech Stack:** Node 22, Express 4, `node:test`, `supertest`. No build step; plain ESM.

## Global Constraints

- No build step; plain ESM.
- **IPv4 extraction:** first address with `family==='inet'` and `scope==='global'`, skipping the `lo` interface; missing `state`/`network` → `''`.
- **List route returns a slim projection** `{ name, type, status, ipv4 }` (the frontend uses only these).
- **OCI source:** `{ type:'image', alias:<image>, server: body.imageServer || 'https://docker.io', protocol:'oci' }`. Selected when `body.protocol === 'oci'`. **OCI forces `type:'container'`.**
- **buildCreateSpec source order:** local `imageFingerprint` → OCI (`protocol==='oci'`) → simplestreams default (`https://images.linuxcontainers.org`).
- Existing LXC-alias and local-image create paths unchanged; create validation unchanged (`image` or `imageFingerprint` required).
- Image tag explicit; bump `:v7 → :v8`. Deployment already uses `strategy: Recreate`.

---

### Task 1: `instanceIPv4` pure helper

**Files:**
- Create: `incus-control/lib/instanceIPv4.js`
- Test: `incus-control/test/instanceIPv4.test.js`

**Interfaces:**
- Produces: `instanceIPv4(inst) → string`.

- [ ] **Step 1: Write `incus-control/test/instanceIPv4.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instanceIPv4 } from '../lib/instanceIPv4.js';

test('returns the first global inet address, skipping lo / link / ipv6', () => {
  const inst = { state: { network: {
    lo: { addresses: [{ family: 'inet', scope: 'local', address: '127.0.0.1' }] },
    eth0: { addresses: [
      { family: 'inet6', scope: 'global', address: 'fd00::1' },
      { family: 'inet', scope: 'link', address: '169.254.0.1' },
      { family: 'inet', scope: 'global', address: '192.168.1.140' },
    ] },
  } } };
  assert.equal(instanceIPv4(inst), '192.168.1.140');
});

test('empty when stopped / no state / no network', () => {
  assert.equal(instanceIPv4({ status: 'Stopped' }), '');
  assert.equal(instanceIPv4({ state: {} }), '');
  assert.equal(instanceIPv4({}), '');
  assert.equal(instanceIPv4({ state: { network: { lo: { addresses: [{ family: 'inet', scope: 'local', address: '127.0.0.1' }] } } } }), '');
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/instanceIPv4.test.js`
Expected: FAIL — cannot find module `../lib/instanceIPv4.js`.

- [ ] **Step 3: Implement `incus-control/lib/instanceIPv4.js`**

```js
// Extract the first global IPv4 address from an instance's (recursion=2) state.
export function instanceIPv4(inst) {
  const network = inst && inst.state && inst.state.network;
  if (!network) return '';
  for (const [nic, data] of Object.entries(network)) {
    if (nic === 'lo') continue;
    for (const addr of (data && data.addresses) || []) {
      if (addr.family === 'inet' && addr.scope === 'global') return addr.address;
    }
  }
  return '';
}
```

- [ ] **Step 4: Run it — verify it passes**

Run: `cd incus-control && node --test test/instanceIPv4.test.js`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/instanceIPv4.js incus-control/test/instanceIPv4.test.js
git commit -m "feat(incus-control): instanceIPv4 state extractor"
```

---

### Task 2: listInstances recursion=2 + slim list projection with ipv4

**Files:**
- Modify: `incus-control/lib/incusClient.js`
- Modify: `incus-control/test/incusClient.test.js`
- Modify: `incus-control/routes/instances.js`
- Test: `incus-control/test/instances-api.test.js` (add one case)

**Interfaces:**
- Consumes: `instanceIPv4` (Task 1).
- Produces: `listInstances()` uses `recursion=2`; `GET /api/servers/:serverId/instances` returns `[{ name, type, status, ipv4 }]`.

- [ ] **Step 1: Change `listInstances` in `incus-control/lib/incusClient.js`**

Change the `listInstances` line from `recursion=1` to `recursion=2`:

```js
    listInstances: () => call('GET', '/1.0/instances?recursion=2'),
```

- [ ] **Step 2: Update the existing incusClient test path**

In `incus-control/test/incusClient.test.js`, the `sync response returns metadata` test maps `'GET /1.0/instances?recursion=1'`. Change that key to `'GET /1.0/instances?recursion=2'`.

- [ ] **Step 3: Write the failing list-shape test in `incus-control/test/instances-api.test.js`**

Append:

```js
test('instances list returns a slim shape with ipv4 from state', async () => {
  const factory = async () => ({
    listInstances: async () => [{
      name: 'web', type: 'container', status: 'Running',
      config: { 'image.os': 'Debian' }, // extra field that must NOT leak
      state: { network: {
        eth0: { addresses: [{ family: 'inet', scope: 'global', address: '192.168.1.50' }] },
        lo: { addresses: [{ family: 'inet', scope: 'local', address: '127.0.0.1' }] },
      } },
    }],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body[0], { name: 'web', type: 'container', status: 'Running', ipv4: '192.168.1.50' });
});
```

- [ ] **Step 4: Run it — verify it fails**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — the list route currently returns the raw instance (with `config`/`state`), not the slim `{name,type,status,ipv4}`.

- [ ] **Step 5: Slim the list route in `incus-control/routes/instances.js`**

Add the import at the top:

```js
import { instanceIPv4 } from '../lib/instanceIPv4.js';
```

Replace the list route handler body so it projects each instance:

```js
  router.get('/api/servers/:serverId/instances', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const list = await c.listInstances();
    res.json((Array.isArray(list) ? list : []).map((i) => ({
      name: i.name, type: i.type, status: i.status, ipv4: instanceIPv4(i),
    })));
  }));
```

- [ ] **Step 6: Run the suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all PASS (existing "viewer can list" still passes — it asserts `name`, which the slim shape keeps; the new test passes).

- [ ] **Step 7: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/test/incusClient.test.js incus-control/routes/instances.js incus-control/test/instances-api.test.js
git commit -m "feat(incus-control): instances list carries ipv4 (recursion=2 + slim projection)"
```

---

### Task 3: OCI source branch in buildCreateSpec

**Files:**
- Modify: `incus-control/routes/instances.js`
- Test: `incus-control/test/instances-api.test.js` (add cases)

**Interfaces:**
- Produces: create accepts `protocol:'oci'` → OCI source; OCI forces `type:'container'`.

- [ ] **Step 1: Add failing OCI tests to `incus-control/test/instances-api.test.js`**

Append:

```js
test('create an OCI container uses an oci source (default docker.io) and forces type container', async () => {
  let captured = null;
  const factory = async () => ({ createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'nginx', image: 'nginx', protocol: 'oci', type: 'virtual-machine' });
  assert.equal(res.status, 201);
  assert.deepEqual(captured.source, { type: 'image', alias: 'nginx', server: 'https://docker.io', protocol: 'oci' });
  assert.equal(captured.type, 'container'); // VM request ignored for OCI
});

test('OCI create honors a custom registry', async () => {
  let captured = null;
  const factory = async () => ({ createInstance: async (spec) => { captured = spec; return { status: 'Success' }; } });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await ad.post(`/api/servers/${srv.body.id}/instances`).send({ name: 'app', image: 'org/app:1', protocol: 'oci', imageServer: 'https://ghcr.io' });
  assert.equal(captured.source.server, 'https://ghcr.io');
  assert.equal(captured.source.protocol, 'oci');
});
```

- [ ] **Step 2: Run them — verify they fail**

Run: `cd incus-control && node --test test/instances-api.test.js`
Expected: FAIL — no OCI branch; `captured.source` would be a simplestreams source and `type` would be `virtual-machine`.

- [ ] **Step 3: Update `buildCreateSpec` in `incus-control/routes/instances.js`**

Replace the whole `buildCreateSpec` function with:

```js
function buildCreateSpec(body) {
  const isOci = body.protocol === 'oci';
  const spec = {
    name: body.name,
    type: isOci ? 'container' : (body.type === 'virtual-machine' ? 'virtual-machine' : 'container'),
  };
  if (body.imageFingerprint) {
    spec.source = { type: 'image', fingerprint: body.imageFingerprint };
  } else if (isOci) {
    spec.source = { type: 'image', alias: body.image, server: body.imageServer || 'https://docker.io', protocol: 'oci' };
  } else {
    spec.source = {
      type: 'image',
      alias: body.image,
      server: body.imageServer || 'https://images.linuxcontainers.org',
      protocol: 'simplestreams',
    };
  }
  if (Array.isArray(body.profiles) && body.profiles.length) spec.profiles = body.profiles;
  const config = {};
  if (body.cpu) config['limits.cpu'] = String(body.cpu);
  if (body.memory) config['limits.memory'] = String(body.memory);
  if (Object.keys(config).length) spec.config = config;
  if (body.disk) spec.devices = { root: { type: 'disk', pool: body.pool || 'default', path: '/', size: String(body.disk) } };
  return spec;
}
```

- [ ] **Step 4: Run the suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all PASS (local + simplestreams create tests from earlier still green — regression check).

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/instances.js incus-control/test/instances-api.test.js
git commit -m "feat(incus-control): create OCI/Docker containers (oci source branch)"
```

---

### Task 4: Frontend — IPv4 column + OCI Source control

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: slim list shape (`ipv4`), create body (`protocol`, `imageServer`).

- [ ] **Step 1: Add failing static assertions to `incus-control/test/static.test.js`**

Add to the existing test body:

```js
  assert.match(res.text, /<th>IPv4<\/th>/);
  assert.match(res.text, /id="c-source"/);
  assert.match(res.text, /id="c-registry"/);
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — markup not present.

- [ ] **Step 3: Update `incus-control/public/index.html`**

Add the IPv4 header — change the instances table `<thead>` row to:

```html
        <thead><tr><th>Name</th><th>Type</th><th>Status</th><th>IPv4</th><th>Actions</th></tr></thead>
```

In the create dialog, change the image label to a generic label and add the Source select + registry row. Replace:

```html
      <label>Image alias <input id="c-image" value="debian/12" required /></label>
```

with:

```html
      <label>Source
        <select id="c-source">
          <option value="linux">Linux image (LXC)</option>
          <option value="oci">Docker / OCI</option>
        </select>
      </label>
      <label>Image <input id="c-image" value="debian/12" required /></label>
      <label id="c-registry-row" class="hidden">Registry <input id="c-registry" value="https://docker.io" /></label>
```

- [ ] **Step 4: Update `incus-control/public/app.js`**

Add the IPv4 cell in `row()` — change its `tr.innerHTML` to include an IPv4 cell between Status and the actions cell:

```js
  tr.innerHTML = `
    <td>${inst.name}</td>
    <td>${inst.type || ''}</td>
    <td class="status-${inst.status}">${inst.status || ''}</td>
    <td>${inst.ipv4 || ''}</td>
    <td class="op-only"></td>`;
```

Add an `applySourceMode` function (near the create helpers):

```js
function applySourceMode() {
  const oci = $('#c-source').value === 'oci';
  $('#c-registry-row').classList.toggle('hidden', !oci);
  $('#c-image').placeholder = oci ? 'e.g. nginx or nginx:alpine' : 'e.g. debian/12';
  const type = $('#c-type');
  if (oci) { type.value = 'container'; type.disabled = true; } else { type.disabled = false; }
}
```

In `pickRemote` and `pickLocal`, before `$('#create-dialog').showModal();`, force Linux source:

```js
  $('#c-source').value = 'linux';
  applySourceMode();
```

Wire the Source change + the New-instance reset. Replace the existing `#new-instance` listener with:

```js
$('#new-instance').addEventListener('click', () => {
  selectedImage = null;
  $('#c-source').value = 'linux';
  $('#c-image').value = 'debian/12';
  applySourceMode();
  $('#create-dialog').showModal();
});
$('#c-source').addEventListener('change', () => {
  if ($('#c-source').value === 'oci') selectedImage = null;
  applySourceMode();
});
```

Replace the create-submit body-construction block (the `if (selectedImage ... local) { ... } else { body.image = ... }`) with:

```js
  if (selectedImage && selectedImage.kind === 'local') {
    body.imageFingerprint = selectedImage.fingerprint;
  } else if ($('#c-source').value === 'oci') {
    body.protocol = 'oci';
    body.image = $('#c-image').value.trim();
    body.imageServer = $('#c-registry').value.trim() || undefined;
    body.type = 'container';
  } else {
    body.image = $('#c-image').value.trim();
  }
```

- [ ] **Step 5: Run the static test + full suite**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/static.test.js
git commit -m "feat(incus-control): IPv4 column + Docker/OCI source in create dialog"
```

---

### Task 5: Ship it (image `:v8`)

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Bump the image tag** `incus-control:v7` → `incus-control:v8`.

- [ ] **Step 2: Commit**

```bash
git add k8s/incus-control/deployment.yaml
git commit -m "chore(incus-control): bump image to :v8 (IPv4 column + OCI)"
```

- [ ] **Step 3: (Controller) build, push, deploy, verify**

```bash
podman build -t 192.168.1.156:5000/incus-control:v8 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v8
git push origin main
kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite
kubectl -n incus-control rollout status deploy/incus-control
```
Live-verify: instances list shows the running `test` container's IPv4; create a Docker container (e.g. `nginx` from docker.io via the OCI source) and confirm it appears; then delete it.

---

## Self-Review

**Spec coverage:**
- IPv4 extraction pure helper (spec §Backend) → Task 1. ✔
- recursion=2 + slim list projection with ipv4 (spec §Backend) → Task 2. ✔
- OCI source branch + type-forced-container (spec §Backend) → Task 3. ✔
- IPv4 column + Source/registry UI + browser interaction + submit (spec §Frontend) → Task 4. ✔
- Deploy `:v8` (spec §Deployment) → Task 5. ✔

**Non-goals honored:** no IPv6, no OCI browsing, no OCI-VM (type forced container in both backend Task 3 and frontend Task 4). Existing LXC/local create paths unchanged (Task 3 keeps both branches; regression tests remain).

**Placeholder scan:** none; every step has complete code + expected output.

**Type consistency:** slim list item `{ name, type, status, ipv4 }` matches between Task 2 (route), Task 2 test, and Task 4 `row()`. Create body `protocol`/`imageServer` match between Task 3 (buildCreateSpec) and Task 4 (submit). `instanceIPv4` signature matches between Task 1 and Task 2's import. `#c-source`/`#c-registry`/`#c-registry-row` ids match between Task 4's HTML and its JS.
