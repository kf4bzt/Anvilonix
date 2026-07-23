# Incus Control — Phase 4: Health + Resources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A host-health dashboard (memory + storage bars, CPU threads), per-instance memory on tiles, and read-only Networks/Storage/Profiles views. Ships as `:v15`.

**Architecture:** New `incusClient` read methods; pure `lib/health.js` normalizers; `projectInstance` gains `memory`; `routes/health.js` (`/health`, `/resources`) with a shared `assemblePools`; frontend Health + Resources modals + a tile Memory field + neon bars.

**Tech Stack:** Node 22, Express 4, `node:test`, `supertest`. No build step; plain ESM.

## Global Constraints

- No build step; plain ESM. New routes are `GET`, read-only, any authed (no role gate).
- **Validated shapes (do not change):** `/1.0/resources` → `cpu.total`, `memory.used`, `memory.total`; `/1.0/storage-pools?recursion=1` items have `name`, `driver`; `/1.0/storage-pools/<p>/resources` → `space.{used,total}`; `/1.0/networks?recursion=1` items have `name,type,managed`; `/1.0/profiles?recursion=1` items have `name,description,used_by[]`; instance `state.memory.usage` (bytes, present in the `recursion=2` list).
- Bytes are raw in the API/JSON; **formatted client-side** (`fmtBytes`). All rendering via `textContent`.
- **CPU% deferred** (no delta sampling this phase).
- Image tag explicit; bump `:v14 → :v15`. Deployment uses `strategy: Recreate`.

---

### Task 1: incusClient read methods

**Files:**
- Modify: `incus-control/lib/incusClient.js`
- Modify: `incus-control/test/incusClient.test.js` (add a case)

**Interfaces:**
- Produces: `getResources()`, `listNetworks()`, `listStoragePools()`, `storagePoolResources(pool)`, `listProfiles()`.

- [ ] **Step 1: Add a failing test to `incus-control/test/incusClient.test.js`** (reuses `fakeTransport`)

```js
test('health/resource methods hit the right paths', async () => {
  const { request } = fakeTransport({
    'GET /1.0/resources': { statusCode: 200, json: { type: 'sync', metadata: { cpu: { total: 12 } } } },
    'GET /1.0/networks?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'br0' }] } },
    'GET /1.0/storage-pools?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'default', driver: 'btrfs' }] } },
    'GET /1.0/storage-pools/default/resources': { statusCode: 200, json: { type: 'sync', metadata: { space: { used: 1, total: 2 } } } },
    'GET /1.0/profiles?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'default' }] } },
  });
  const c = createIncusClient({ request });
  assert.equal((await c.getResources()).cpu.total, 12);
  assert.equal((await c.listNetworks())[0].name, 'br0');
  assert.equal((await c.listStoragePools())[0].driver, 'btrfs');
  assert.equal((await c.storagePoolResources('default')).space.used, 1);
  assert.equal((await c.listProfiles())[0].name, 'default');
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: FAIL — `c.getResources is not a function`.

- [ ] **Step 3: Add the methods in `incus-control/lib/incusClient.js`** (after the snapshot methods)

```js
    getResources: () => call('GET', '/1.0/resources'),
    listNetworks: () => call('GET', '/1.0/networks?recursion=1'),
    listStoragePools: () => call('GET', '/1.0/storage-pools?recursion=1'),
    storagePoolResources: (pool) => call('GET', `/1.0/storage-pools/${enc(pool)}/resources`),
    listProfiles: () => call('GET', '/1.0/profiles?recursion=1'),
```

- [ ] **Step 4: Run it — verify it passes**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/test/incusClient.test.js
git commit -m "feat(incus-control): incusClient resources/networks/storage/profiles methods"
```

---

### Task 2: health normalizers + per-instance memory

**Files:**
- Create: `incus-control/lib/health.js`
- Modify: `incus-control/lib/instanceView.js`
- Test: `incus-control/test/health.test.js`
- Modify: `incus-control/test/instanceView.test.js`, `incus-control/test/instances-api.test.js`

**Interfaces:**
- Produces: `normalizeHostResources`, `normalizeNetwork`, `normalizeProfile`, `normalizePool`; `projectInstance` output gains `memory`.

- [ ] **Step 1: Write `incus-control/test/health.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHostResources, normalizeNetwork, normalizeProfile, normalizePool } from '../lib/health.js';

test('normalizeHostResources maps cpu.total/memory, defaults to 0', () => {
  assert.deepEqual(normalizeHostResources({ cpu: { total: 12 }, memory: { used: 100, total: 400 } }), { cpuThreads: 12, memoryUsed: 100, memoryTotal: 400 });
  assert.deepEqual(normalizeHostResources({}), { cpuThreads: 0, memoryUsed: 0, memoryTotal: 0 });
});

test('normalizeNetwork: managed bool + description default', () => {
  assert.deepEqual(normalizeNetwork({ name: 'br0', type: 'bridge', managed: true }), { name: 'br0', type: 'bridge', managed: true, description: '' });
  assert.equal(normalizeNetwork({ name: 'lo', type: 'loopback' }).managed, false);
});

test('normalizeProfile: usedBy count', () => {
  assert.deepEqual(normalizeProfile({ name: 'default', used_by: ['/1.0/instances/a', '/1.0/instances/b'] }), { name: 'default', description: '', usedBy: 2 });
  assert.equal(normalizeProfile({ name: 'x' }).usedBy, 0);
});

test('normalizePool: name/driver + space defaults to 0', () => {
  assert.deepEqual(normalizePool({ name: 'default', driver: 'btrfs' }, { used: 5, total: 20 }), { name: 'default', driver: 'btrfs', used: 5, total: 20 });
  assert.deepEqual(normalizePool({ name: 'p' }, undefined), { name: 'p', driver: '', used: 0, total: 0 });
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/health.test.js`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Implement `incus-control/lib/health.js`**

```js
export function normalizeHostResources(r) {
  const c = (r && r.cpu) || {};
  const m = (r && r.memory) || {};
  return { cpuThreads: c.total || 0, memoryUsed: m.used || 0, memoryTotal: m.total || 0 };
}

export function normalizeNetwork(n) {
  return { name: n.name || '', type: n.type || '', managed: !!n.managed, description: n.description || '' };
}

export function normalizeProfile(p) {
  return { name: p.name || '', description: p.description || '', usedBy: (p.used_by || []).length };
}

export function normalizePool(p, space) {
  const s = space || {};
  return { name: p.name || '', driver: p.driver || '', used: s.used || 0, total: s.total || 0 };
}
```

- [ ] **Step 4: Run the health test — verify it passes**

Run: `cd incus-control && node --test test/health.test.js`
Expected: PASS (4 tests).

- [ ] **Step 5: Add `memory` to `projectInstance` in `incus-control/lib/instanceView.js`**

In the returned object, add a `memory` field (bytes from state):
```js
    memory: (inst.state && inst.state.memory && inst.state.memory.usage) || 0,
```

- [ ] **Step 6: Update `incus-control/test/instanceView.test.js`**

In the `'maps image, created, ipv4, and core fields'` test, add `state.memory` to the input and `memory` to the expected. Change its input `state` to include memory and add `memory` to the `deepEqual`:
- input `state`: `{ network: { eth0: { addresses: [{ family: 'inet', scope: 'global', address: '192.168.1.50' }] } }, memory: { usage: 52428800 } }`
- expected object: add `memory: 52428800`.

Also add a small assertion that missing state → `memory: 0`:
```js
test('memory defaults to 0 when no state', () => {
  assert.equal(projectInstance({ name: 'x', type: 'container', config: {} }, 's').memory, 0);
});
```

- [ ] **Step 7: Update the list test in `incus-control/test/instances-api.test.js`**

In the `'instances list returns the projected shape …'` test, add `memory: { usage: 12345 }` to the fake instance's `state`, and add `memory: 12345` to the `deepEqual` expected object.

- [ ] **Step 8: Run the full suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 9: Commit**

```bash
git add incus-control/lib/health.js incus-control/lib/instanceView.js incus-control/test/health.test.js incus-control/test/instanceView.test.js incus-control/test/instances-api.test.js
git commit -m "feat(incus-control): health normalizers + per-instance memory in projection"
```

---

### Task 3: Health + Resources routes

**Files:**
- Create: `incus-control/routes/health.js`
- Modify: `incus-control/server.js`
- Test: `incus-control/test/health-api.test.js`

**Interfaces:**
- Produces: `healthRoutes({ getServerStore, clientFactory })`; `GET /api/servers/:serverId/health`, `GET /api/servers/:serverId/resources`.

- [ ] **Step 1: Write `incus-control/test/health-api.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const client = {
    getResources: async () => ({ cpu: { total: 12 }, memory: { used: 1000, total: 4000 } }),
    listStoragePools: async () => [{ name: 'default', driver: 'btrfs' }],
    storagePoolResources: async () => ({ space: { used: 500, total: 2000 } }),
    listNetworks: async () => [{ name: 'br0', type: 'bridge', managed: true }],
    listProfiles: async () => [{ name: 'default', used_by: ['/1.0/instances/a'] }],
  };
  return async () => client;
}

async function seeded() {
  const { app } = await makeApp({ clientFactory: fakeFactory() });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, serverId: srv.body.id };
}

test('GET health returns cpu/memory + assembled pools', async () => {
  const { app, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  const res = await ad.get(`/api/servers/${serverId}/health`);
  assert.equal(res.status, 200);
  assert.equal(res.body.cpuThreads, 12);
  assert.equal(res.body.memoryUsed, 1000);
  assert.deepEqual(res.body.pools, [{ name: 'default', driver: 'btrfs', used: 500, total: 2000 }]);
});

test('GET resources returns networks + pools + profiles', async () => {
  const { app, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  const res = await ad.get(`/api/servers/${serverId}/resources`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.networks, [{ name: 'br0', type: 'bridge', managed: true, description: '' }]);
  assert.deepEqual(res.body.pools, [{ name: 'default', driver: 'btrfs', used: 500, total: 2000 }]);
  assert.deepEqual(res.body.profiles, [{ name: 'default', description: '', usedBy: 1 }]);
});

test('unknown server → 404', async () => {
  const { app } = await seeded();
  const ad = await loggedInAgent(app);
  assert.equal((await ad.get('/api/servers/nope/health')).status, 404);
  assert.equal((await ad.get('/api/servers/nope/resources')).status, 404);
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/health-api.test.js`
Expected: FAIL — routes not mounted (404).

- [ ] **Step 3: Implement `incus-control/routes/health.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { normalizeHostResources, normalizeNetwork, normalizeProfile, normalizePool } from '../lib/health.js';

export function healthRoutes({ getServerStore, clientFactory }) {
  const router = Router();

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { res.status(404).json({ error: 'unknown server' }); return null; }
    return clientFactory(server);
  }

  async function assemblePools(c) {
    const list = await c.listStoragePools();
    const out = [];
    for (const p of (Array.isArray(list) ? list : [])) {
      let space = {};
      try { const r = await c.storagePoolResources(p.name); space = (r && r.space) || {}; } catch { space = {}; }
      out.push(normalizePool(p, space));
    }
    return out;
  }

  router.get('/api/servers/:serverId/health', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const [resources, pools] = await Promise.all([c.getResources(), assemblePools(c)]);
    res.json({ ...normalizeHostResources(resources), pools });
  }));

  router.get('/api/servers/:serverId/resources', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const [nets, pools, profs] = await Promise.all([c.listNetworks(), assemblePools(c), c.listProfiles()]);
    res.json({
      networks: (Array.isArray(nets) ? nets : []).map(normalizeNetwork),
      pools,
      profiles: (Array.isArray(profs) ? profs : []).map(normalizeProfile),
    });
  }));

  return router;
}
```

- [ ] **Step 4: Wire into `incus-control/server.js`**

Add import:
```js
import { healthRoutes } from './routes/health.js';
```
After `app.use(snapshotRoutes(...))`, add:
```js
  app.use(healthRoutes({ getServerStore, clientFactory: resolvedClientFactory }));
```

- [ ] **Step 5: Run the suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add incus-control/routes/health.js incus-control/server.js incus-control/test/health-api.test.js
git commit -m "feat(incus-control): health + resources routes"
```

---

### Task 4: Frontend — Health panel, Resources modal, tile Memory

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/styles.css`
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: `GET …/health`, `GET …/resources`; the projected `memory` field.

- [ ] **Step 1: Add failing static assertions to `incus-control/test/static.test.js`**

Add:
```js
  assert.match(res.text, /id="health-dialog"/);
  assert.match(res.text, /id="resources-dialog"/);
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL.

- [ ] **Step 3: Update `incus-control/public/index.html`**

In the header, add two buttons right before `<button id="browse-images"`:
```html
      <button id="health-btn" title="Host health">Health</button>
      <button id="resources-btn" title="Networks / storage / profiles">Resources</button>
```
Add these two dialogs right before `<dialog id="snapshots-dialog">`:
```html
  <dialog id="health-dialog">
    <div class="images-head"><h2>Host Health</h2><span class="spacer"></span><button type="button" id="health-close">Close</button></div>
    <p id="health-status" class="muted"></p>
    <div id="health-body"></div>
  </dialog>

  <dialog id="resources-dialog">
    <div class="images-head">
      <h2>Resources</h2>
      <div class="tabs">
        <button type="button" id="rtab-networks" class="tab active">Networks</button>
        <button type="button" id="rtab-storage" class="tab">Storage</button>
        <button type="button" id="rtab-profiles" class="tab">Profiles</button>
      </div>
      <span class="spacer"></span>
      <button type="button" id="resources-close">Close</button>
    </div>
    <p id="resources-status" class="muted"></p>
    <div class="images-table-wrap"><table id="resources-table"><thead></thead><tbody></tbody></table></div>
  </dialog>
```

- [ ] **Step 4: Append styles to `incus-control/public/styles.css`**

```css
#health-dialog { width: min(560px, 92vw); }
#resources-dialog { width: min(820px, 94vw); }
.bar-wrap { margin:.5rem 0; }
.bar-label { display:flex; justify-content:space-between; gap:1rem; font-size:.85rem; margin-bottom:.2rem; color:var(--text); }
.bar { height:12px; background:#0e141c; border:1px solid var(--edge); border-radius:6px; overflow:hidden; }
.bar-fill { height:100%; background:var(--neon); box-shadow:0 0 10px var(--neon); }
.health-cpu { color:var(--neon2); font-size:.95rem; margin:.2rem 0 .7rem; }
```

- [ ] **Step 5: Update `incus-control/public/app.js`**

Add a Memory field to `tile()` — add it to the `t.append(...)` field list (after `field('Image', inst.image)`):
```js
    field('Memory', inst.memory ? fmtBytes(inst.memory) : ''),
```

Add these helpers + functions (near the other modal helpers):
```js
function fmtBytes(n) {
  n = Number(n) || 0;
  if (n <= 0) return '0';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

function barEl(label, used, total) {
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0;
  const wrap = document.createElement('div'); wrap.className = 'bar-wrap';
  const lab = document.createElement('div'); lab.className = 'bar-label';
  const l = document.createElement('span'); l.textContent = label;
  const r = document.createElement('span'); r.textContent = `${fmtBytes(used)} / ${fmtBytes(total)} (${pct}%)`;
  lab.append(l, r);
  const bar = document.createElement('div'); bar.className = 'bar';
  const fill = document.createElement('div'); fill.className = 'bar-fill'; fill.style.width = `${pct}%`;
  bar.append(fill);
  wrap.append(lab, bar);
  return wrap;
}

let healthTimer = null;
async function openHealth() {
  if (!currentServer) { alert('Select a server first.'); return; }
  $('#health-dialog').showModal();
  await refreshHealth();
  // Only arm the poll if the dialog is still open — it may have been closed
  // (Escape/Close) during the await, in which case no 'close' event will clear a timer.
  if ($('#health-dialog').open) healthTimer = setInterval(refreshHealth, 5000);
}
async function refreshHealth() {
  let h;
  try { h = await api('GET', `/api/servers/${currentServer}/health`); }
  catch (e) { $('#health-status').textContent = `Error: ${e.message}`; return; }
  $('#health-status').textContent = '';
  const body = $('#health-body'); body.innerHTML = '';
  const cpu = document.createElement('div'); cpu.className = 'health-cpu'; cpu.textContent = `CPU: ${h.cpuThreads} threads`; body.append(cpu);
  body.append(barEl('Memory', h.memoryUsed, h.memoryTotal));
  for (const p of h.pools) body.append(barEl(`Storage · ${p.name} (${p.driver})`, p.used, p.total));
}
function closeHealth() { if (healthTimer) { clearInterval(healthTimer); healthTimer = null; } }

let resourcesData = { networks: [], pools: [], profiles: [] };
let rtab = 'networks';
async function openResources() {
  if (!currentServer) { alert('Select a server first.'); return; }
  rtab = 'networks'; setRtab();
  $('#resources-dialog').showModal();
  $('#resources-status').textContent = 'Loading…';
  try { resourcesData = await api('GET', `/api/servers/${currentServer}/resources`); $('#resources-status').textContent = ''; }
  catch (e) { $('#resources-status').textContent = `Error: ${e.message}`; resourcesData = { networks: [], pools: [], profiles: [] }; }
  renderResources();
}
function setRtab() { for (const t of ['networks', 'storage', 'profiles']) $(`#rtab-${t}`).classList.toggle('active', rtab === t); }
function renderResources() {
  const thead = $('#resources-table thead'), tbody = $('#resources-table tbody');
  tbody.innerHTML = '';
  if (rtab === 'networks') {
    thead.innerHTML = '<tr><th>Name</th><th>Type</th><th>Managed</th></tr>';
    for (const n of resourcesData.networks) { const tr = document.createElement('tr'); tr.append(cell(n.name), cell(n.type), cell(n.managed ? 'yes' : '')); tbody.append(tr); }
  } else if (rtab === 'storage') {
    thead.innerHTML = '<tr><th>Name</th><th>Driver</th><th>Usage</th></tr>';
    for (const p of resourcesData.pools) { const tr = document.createElement('tr'); const u = document.createElement('td'); u.append(barEl('', p.used, p.total)); tr.append(cell(p.name), cell(p.driver)); tr.append(u); tbody.append(tr); }
  } else {
    thead.innerHTML = '<tr><th>Name</th><th>Description</th><th>Used by</th></tr>';
    for (const p of resourcesData.profiles) { const tr = document.createElement('tr'); tr.append(cell(p.name), cell(p.description), cell(String(p.usedBy))); tbody.append(tr); }
  }
}
```

Wire the listeners near the bottom:
```js
$('#health-btn').addEventListener('click', openHealth);
$('#health-close').addEventListener('click', () => $('#health-dialog').close());
$('#health-dialog').addEventListener('close', closeHealth);
$('#resources-btn').addEventListener('click', openResources);
$('#resources-close').addEventListener('click', () => $('#resources-dialog').close());
$('#rtab-networks').addEventListener('click', () => { rtab = 'networks'; setRtab(); renderResources(); });
$('#rtab-storage').addEventListener('click', () => { rtab = 'storage'; setRtab(); renderResources(); });
$('#rtab-profiles').addEventListener('click', () => { rtab = 'profiles'; setRtab(); renderResources(); });
```

(`cell` already exists and is reused.)

- [ ] **Step 6: Run the static test + full suite**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 7: Commit**

```bash
git add incus-control/public/index.html incus-control/public/styles.css incus-control/public/app.js incus-control/test/static.test.js
git commit -m "feat(incus-control): host health dashboard + resources modal + tile memory"
```

---

### Task 5: Ship it (image `:v15`) + live-verify

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Bump the image tag** `incus-control:v14` → `incus-control:v15`.

- [ ] **Step 2: Commit**

```bash
git add k8s/incus-control/deployment.yaml
git commit -m "chore(incus-control): bump image to :v15 (health + resources)"
```

- [ ] **Step 3: (Controller) build, push, deploy, live-verify**

```bash
podman build -t 192.168.1.156:5000/incus-control:v15 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v15
git push origin main
kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite
kubectl -n incus-control rollout status deploy/incus-control
```
Live-verify (real HTTP through the app): `GET …/health` returns cpuThreads/memoryUsed/memoryTotal + pools with usage; `GET …/resources` returns networks/pools/profiles; the instances list carries `memory`. Browser: Health modal shows memory + storage bars and auto-refreshes; Resources modal tabs list networks/storage/profiles; a running tile shows Memory.

---

## Self-Review

**Spec coverage:**
- 5 client read methods (spec §Backend) → Task 1. ✔
- Pure normalizers + `projectInstance.memory` (spec §Backend) → Task 2. ✔
- `/health` + `/resources` routes with `assemblePools`, any authed (spec §Backend/Security) → Task 3. ✔
- Health dashboard (bars + auto-refresh), Resources modal (3 tabs), tile Memory (spec §Frontend) → Task 4. ✔
- `:v15` deploy + live-verify (spec §Deployment) → Task 5. ✔

**Non-goals honored:** no CPU%, no writes, no Prometheus. Read-only GET routes.

**Placeholder scan:** none; validated shapes used; every code step complete.

**Type consistency:** `normalizePool` output `{name,driver,used,total}` matches Task 2, Task 3 (`assemblePools` + both routes), and Task 4 (`barEl`/storage tab). `normalizeHostResources` `{cpuThreads,memoryUsed,memoryTotal}` matches Task 2, Task 3 `/health`, Task 4 `refreshHealth`. `normalizeNetwork`/`normalizeProfile` shapes match Task 2, Task 3 `/resources`, Task 4 render. `projectInstance.memory` matches Task 2 and Task 4 `tile()`. Client method names match Task 1, Task 3 fake, Task 3 route.
