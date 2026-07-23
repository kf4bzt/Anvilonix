# Incus Control — Tile Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the instances table with neon-outlined tiles grouped into three sections (Containers / Virtual Machines / Docker OCI), each tile showing Name, Type, Status, IPv4, Host, Created, Image + actions. Ships as `:v14`.

**Architecture:** A pure `projectInstance(inst, serverName)` enriches the list projection (adds host/createdAt/image/category); the list route returns it; the frontend renders three grouped tile grids.

**Tech Stack:** Node 22, Express 4, `node:test`, `supertest`. No build step; plain ESM.

## Global Constraints

- No build step; plain ESM.
- **Validated field sources (do not change):** `category` = `vm` if `type==='virtual-machine'`, else `oci` if `config['image.type']==='oci'`, else `container`. `host` = `inst.location` if set and `!== 'none'`, else the server registry name. `image` = `config['image.description']`. `createdAt` = `created_at`. `ipv4` via existing `instanceIPv4`.
- List route still fetches `recursion=2` (carries `config` + `state`); no auth change (any authed).
- Actions unchanged and `op-only`; all tile text via `textContent` (no XSS).
- Image tag explicit; bump `:v13 → :v14`. Deployment uses `strategy: Recreate`.

---

### Task 1: Backend — projectInstance + enriched list route

**Files:**
- Create: `incus-control/lib/instanceView.js`
- Modify: `incus-control/routes/instances.js`
- Test: `incus-control/test/instanceView.test.js`, `incus-control/test/instances-api.test.js` (update the list test)

**Interfaces:**
- Consumes: `instanceIPv4` (existing).
- Produces: `projectInstance(inst, serverName) → { name, type, status, ipv4, host, createdAt, image, category }`; the list route returns `[projectInstance(...)]`.

- [ ] **Step 1: Write `incus-control/test/instanceView.test.js`**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectInstance } from '../lib/instanceView.js';

const base = (over) => ({ name: 'web', type: 'container', status: 'Running', created_at: '2026-07-23T14:00:00Z', location: 'none', config: {}, state: {}, ...over });

test('classifies vm / oci / container', () => {
  assert.equal(projectInstance(base({ type: 'virtual-machine' }), 's').category, 'vm');
  assert.equal(projectInstance(base({ config: { 'image.type': 'oci' } }), 's').category, 'oci');
  assert.equal(projectInstance(base({ config: { 'image.type': 'squashfs' } }), 's').category, 'container');
});

test('host falls back to server name when location is none/empty; keeps a real location', () => {
  assert.equal(projectInstance(base({ location: 'none' }), 'tardis').host, 'tardis');
  assert.equal(projectInstance(base({ location: '' }), 'tardis').host, 'tardis');
  assert.equal(projectInstance(base({ location: 'node-2' }), 'tardis').host, 'node-2');
});

test('maps image, created, ipv4, and core fields', () => {
  const out = projectInstance(base({
    config: { 'image.description': 'Debian bookworm amd64', 'image.type': 'squashfs' },
    state: { network: { eth0: { addresses: [{ family: 'inet', scope: 'global', address: '192.168.1.50' }] } } },
  }), 'srv');
  assert.deepEqual(out, {
    name: 'web', type: 'container', status: 'Running', ipv4: '192.168.1.50',
    host: 'srv', createdAt: '2026-07-23T14:00:00Z', image: 'Debian bookworm amd64', category: 'container',
  });
});
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/instanceView.test.js`
Expected: FAIL — cannot find module.

- [ ] **Step 3: Implement `incus-control/lib/instanceView.js`**

```js
import { instanceIPv4 } from './instanceIPv4.js';

// Project a (recursion=2) Incus instance into the tile view model.
export function projectInstance(inst, serverName) {
  const config = (inst && inst.config) || {};
  const loc = inst && inst.location;
  const category = inst.type === 'virtual-machine'
    ? 'vm'
    : (config['image.type'] === 'oci' ? 'oci' : 'container');
  return {
    name: inst.name || '',
    type: inst.type || '',
    status: inst.status || '',
    ipv4: instanceIPv4(inst),
    host: loc && loc !== 'none' ? loc : (serverName || ''),
    createdAt: inst.created_at || '',
    image: config['image.description'] || '',
    category,
  };
}
```

- [ ] **Step 4: Run it — verify it passes**

Run: `cd incus-control && node --test test/instanceView.test.js`
Expected: PASS (3 tests).

- [ ] **Step 5: Update the list route in `incus-control/routes/instances.js`**

Replace the import `import { instanceIPv4 } from '../lib/instanceIPv4.js';` with:
```js
import { projectInstance } from '../lib/instanceView.js';
```
Replace the list route handler with one that resolves the server (for its name) and projects:
```js
  router.get('/api/servers/:serverId/instances', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    const c = await clientFactory(server);
    const list = await c.listInstances();
    res.json((Array.isArray(list) ? list : []).map((i) => projectInstance(i, server.name)));
  }));
```
(Leave the other instance routes — get/action/create/delete — using `clientFor` unchanged.)

- [ ] **Step 6: Update the list test in `incus-control/test/instances-api.test.js`**

Replace the existing test named `'instances list returns a slim shape with ipv4 from state'` (the one that `deepEqual`s `{ name, type, status, ipv4 }`) with:

```js
test('instances list returns the projected shape (ipv4/host/created/image/category)', async () => {
  const factory = async () => ({
    listInstances: async () => [{
      name: 'web', type: 'container', status: 'Running', created_at: '2026-07-23T14:00:00Z', location: 'none',
      config: { 'image.description': 'Debian bookworm amd64', 'image.type': 'squashfs' },
      state: { network: {
        eth0: { addresses: [{ family: 'inet', scope: 'global', address: '192.168.1.50' }] },
        lo: { addresses: [{ family: 'inet', scope: 'local', address: '127.0.0.1' }] },
      } },
    }],
  });
  const { app } = await makeApp({ clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'tardis', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await ad.get(`/api/servers/${srv.body.id}/instances`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body[0], {
    name: 'web', type: 'container', status: 'Running', ipv4: '192.168.1.50',
    host: 'tardis', createdAt: '2026-07-23T14:00:00Z', image: 'Debian bookworm amd64', category: 'container',
  });
});
```

- [ ] **Step 7: Run the full suite — verify it passes**

Run: `cd incus-control && npm test`
Expected: all PASS (the "viewer can list" test still passes — it only asserts `body[0].name === 'web'`, which the projection keeps).

- [ ] **Step 8: Commit**

```bash
git add incus-control/lib/instanceView.js incus-control/routes/instances.js incus-control/test/instanceView.test.js incus-control/test/instances-api.test.js
git commit -m "feat(incus-control): projectInstance (host/created/image/category) for tile view"
```

---

### Task 2: Frontend — three-section tile layout

**Files:**
- Modify: `incus-control/public/index.html`
- Modify: `incus-control/public/styles.css`
- Modify: `incus-control/public/app.js`
- Test: `incus-control/test/static.test.js`

**Interfaces:**
- Consumes: the projected list (`{name,type,status,ipv4,host,createdAt,image,category}`).

- [ ] **Step 1: Update `incus-control/test/static.test.js`**

Replace the line `assert.match(res.text, /<th>IPv4<\/th>/);` with:
```js
  assert.match(res.text, /id="tiles-oci"/);
  assert.match(res.text, /Virtual Machines/);
```

- [ ] **Step 2: Run it — verify it fails**

Run: `cd incus-control && node --test test/static.test.js`
Expected: FAIL — the new section markup isn't present yet.

- [ ] **Step 3: Replace the `<main>` block in `incus-control/public/index.html`**

Replace exactly:
```html
    <main>
      <table id="instances">
        <thead><tr><th>Name</th><th>Type</th><th>Status</th><th>IPv4</th><th>Actions</th></tr></thead>
        <tbody></tbody>
      </table>
      <p id="empty" class="hidden">No instances (or no server selected).</p>
    </main>
```
with:
```html
    <main>
      <div id="sections">
        <section class="inst-section" data-cat="container">
          <h2 class="section-head">Containers</h2>
          <div class="tiles" id="tiles-container"></div>
        </section>
        <section class="inst-section" data-cat="vm">
          <h2 class="section-head">Virtual Machines</h2>
          <div class="tiles" id="tiles-vm"></div>
        </section>
        <section class="inst-section" data-cat="oci">
          <h2 class="section-head">Docker OCI</h2>
          <div class="tiles" id="tiles-oci"></div>
        </section>
      </div>
      <p id="empty" class="hidden"></p>
    </main>
```

- [ ] **Step 4: Append styles to `incus-control/public/styles.css`**

```css
#sections { display:flex; flex-direction:column; gap:1.4rem; }
.inst-section[data-cat="container"] { --accent: var(--neon); }
.inst-section[data-cat="vm"] { --accent: var(--neon2); }
.inst-section[data-cat="oci"] { --accent: #39ffa0; }
.section-head { color: var(--accent); border-bottom:1px solid var(--accent); box-shadow:0 6px 10px -10px var(--accent); padding-bottom:.3rem; margin:0 0 .9rem; font-size:1rem; letter-spacing:.06em; text-transform:uppercase; }
.tiles { display:grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap:.8rem; }
.tile { border:1px solid var(--accent); border-radius:10px; padding:.7rem .8rem; background:var(--panel); box-shadow:0 0 14px -3px var(--accent); display:flex; flex-direction:column; gap:.25rem; }
.tile-name { color:var(--accent); font-weight:700; font-size:1.05rem; margin-bottom:.2rem; word-break:break-all; }
.tile-field { display:flex; gap:.4rem; font-size:.84rem; }
.tile-field .k { color:var(--muted); min-width:60px; }
.tile-field .v { color:var(--text); word-break:break-word; }
.tile-actions { margin-top:.55rem; display:flex; flex-wrap:wrap; gap:.35rem; }
.section-empty { color:var(--muted); font-size:.9rem; }
```

- [ ] **Step 5: Update `incus-control/public/app.js`**

Replace the whole `loadInstances` function with:
```js
async function loadInstances() {
  const grids = { container: $('#tiles-container'), vm: $('#tiles-vm'), oci: $('#tiles-oci') };
  for (const g of Object.values(grids)) g.innerHTML = '';
  if (!currentServer) {
    $('#sections').classList.add('hidden');
    const isAdmin = document.body.dataset.role === 'admin';
    $('#empty').textContent = servers.length === 0
      ? (isAdmin ? 'No servers yet — click “+ Server” to add one.' : 'No servers registered. Ask an admin to add one.')
      : 'No server selected.';
    $('#empty').classList.remove('hidden');
    return;
  }
  let list = [];
  try { list = await api('GET', `/api/servers/${currentServer}/instances`); }
  catch (e) { $('#sections').classList.add('hidden'); $('#empty').textContent = `Error: ${e.message}`; $('#empty').classList.remove('hidden'); return; }
  $('#empty').classList.add('hidden');
  $('#sections').classList.remove('hidden');
  const byCat = { container: [], vm: [], oci: [] };
  for (const inst of list) (byCat[inst.category] || byCat.container).push(inst);
  for (const cat of ['container', 'vm', 'oci']) {
    const g = grids[cat];
    if (byCat[cat].length === 0) {
      const p = document.createElement('p'); p.className = 'section-empty'; p.textContent = 'No instances.'; g.append(p);
    } else {
      for (const inst of byCat[cat]) g.append(tile(inst));
    }
  }
}
```

Replace the whole `row(inst)` function with `tile(inst)`:
```js
function tile(inst) {
  const t = document.createElement('div');
  t.className = 'tile';
  const running = inst.status === 'Running';
  const nm = document.createElement('div'); nm.className = 'tile-name'; nm.textContent = inst.name; t.append(nm);
  const field = (k, v, vClass) => {
    const d = document.createElement('div'); d.className = 'tile-field';
    const ks = document.createElement('span'); ks.className = 'k'; ks.textContent = k;
    const vs = document.createElement('span'); vs.className = 'v' + (vClass ? ' ' + vClass : ''); vs.textContent = v || '';
    d.append(ks, vs); return d;
  };
  t.append(
    field('Type', inst.type),
    field('Status', inst.status, `status-${inst.status}`),
    field('IPv4', inst.ipv4),
    field('Host', inst.host),
    field('Created', fmtDate(inst.createdAt)),
    field('Image', inst.image),
  );
  const actions = document.createElement('div'); actions.className = 'tile-actions op-only';
  const btn = (label, fn) => { const b = document.createElement('button'); b.className = 'act'; b.textContent = label; b.onclick = fn; actions.append(b); };
  btn(running ? 'Stop' : 'Start', () => act(inst.name, running ? 'stop' : 'start'));
  btn('Restart', () => act(inst.name, 'restart'));
  btn('Snapshots', () => openSnapshots(inst.name));
  if (running) btn('Console', () => openConsole(inst.name));
  btn('Delete', () => del(inst.name));
  t.append(actions);
  return t;
}
```

(`fmtDate`, `act`, `del`, `openSnapshots`, `openConsole` already exist and are reused.)

- [ ] **Step 6: Run the static test + full suite**

Run: `cd incus-control && npm test`
Expected: all PASS.

- [ ] **Step 7: Commit**

```bash
git add incus-control/public/index.html incus-control/public/styles.css incus-control/public/app.js incus-control/test/static.test.js
git commit -m "feat(incus-control): neon tile layout with Containers/VMs/OCI sections"
```

---

### Task 3: Ship it (image `:v14`) + live-verify

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Bump the image tag** `incus-control:v13` → `incus-control:v14`.

- [ ] **Step 2: Commit**

```bash
git add k8s/incus-control/deployment.yaml
git commit -m "chore(incus-control): bump image to :v14 (tile layout)"
```

- [ ] **Step 3: (Controller) build, push, deploy, live-verify**

```bash
podman build -t 192.168.1.156:5000/incus-control:v14 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v14
git push origin main
kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite
kubectl -n incus-control rollout status deploy/incus-control
```
Live-verify (real HTTP): GET instances returns the projected shape with correct `category`/`host`/`image` for an LXC container and an OCI container (create a throwaway of each, confirm they land in the right categories, clean up). Browser: three neon sections render, tiles show all 7 fields + actions, empty sections say "No instances."

---

## Self-Review

**Spec coverage:**
- `projectInstance` (category/host/image/created + ipv4) (spec §Backend) → Task 1. ✔
- List route returns the projected shape (spec §Backend) → Task 1. ✔
- Three neon sections + tiles + 7 fields + op-only actions + empty "No instances." (spec §Frontend) → Task 2. ✔
- `:v14` deploy + live-verify (spec §Deployment) → Task 3. ✔

**Non-goals honored:** no auth/action changes; no sort/filter; no hover menus; backend change limited to the projection.

**Placeholder scan:** none; validated field sources used; every code step complete.

**Type consistency:** projected item `{name,type,status,ipv4,host,createdAt,image,category}` matches between Task 1 (`projectInstance`), its test, the route, the updated instances-api test, and Task 2's `tile()`/`loadInstances` consumers. `category` values `container|vm|oci` match between `projectInstance` and the frontend grid ids/grouping. `fmtDate` reused for `createdAt`. `row()` removed; only `tile()` remains, referenced solely by `loadInstances`.
