# Cluster Management — Phase B (Form/Grow a Cluster) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From the app (admin), enable clustering on a host, mint a join token, and remove a member — all via the Incus API — while the actual destructive **join** is a displayed CLI helper (token + the exact `incus` command to run on the joining host).

**Architecture:** New client methods (`setServerConfig`, `enableCluster`, `createClusterMember`, `deleteClusterMember`) back admin routes on the existing `routes/cluster.js`; the Cluster view gains Enable / Add-member (token + join instructions) / Remove controls. No join execution by the app.

**Tech Stack:** Node.js ESM, Express, `node --test` + `supertest`, vanilla browser JS.

## Global Constraints

- ESM; Node 22; no new dependencies.
- All Phase B mutations are **admin-only** (`requireRole('admin')`); typed confirmations in the UI for enable/remove.
- The app never executes a join — it displays the minted token + the `incus admin init` join instructions for the operator to run on the joining host.
- **API caveat (user declined live capture):** `enableCluster` (`PUT /1.0/cluster {server_name, enabled:true}`), `setServerConfig` (`PATCH /1.0 {config}`), and `createClusterMember` (`POST /1.0/cluster/members {server_name}`) use the documented best-known shapes; the minted token's exact field/format is surfaced as-returned and confirmed on first real use. These are impactful but not data-destroying; `deleteClusterMember` (`DELETE /1.0/cluster/members/<name>`) is the well-defined removal.
- Frontend interpolation into `innerHTML` wrapped in `escapeHtml()`.

---

### Task 1: Backend — enable / mint-token / remove (client + routes)

**Files:**
- Modify: `incus-control/lib/incusClient.js`
- Modify: `incus-control/routes/cluster.js`
- Test: `incus-control/test/cluster-api.test.js` (extend)

**Interfaces:**
- Produces: client `setServerConfig(config)`, `enableCluster(serverName)`, `createClusterMember(serverName)`, `deleteClusterMember(name, force)`; routes `POST …/cluster/enable`, `POST …/cluster/members`, `DELETE …/cluster/members/:member`.

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/cluster-api.test.js` (extend the existing `fakeFactory` client with the new methods, or add a second factory — the brief adds a dedicated one to avoid touching the existing tests):
```js
function fbFactory() {
  const calls = [];
  const client = {
    getCluster: async () => ({ enabled: false }),
    setServerConfig: async (config) => { calls.push(['config', config]); return {}; },
    enableCluster: async (n) => { calls.push(['enable', n]); return { status: 'Success' }; },
    createClusterMember: async (n) => { calls.push(['token', n]); return { join_token: `TOKEN-${n}` }; },
    deleteClusterMember: async (n, force) => { calls.push(['remove', n, force]); return { status: 'Success' }; },
  };
  const factory = async () => client; factory.calls = calls; return factory;
}
async function seededFB(users) {
  const factory = fbFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('enable clustering sets https_address + enables (admin only)', async () => {
  const { app, factory, serverId } = await seededFB([{ username: 'op', role: 'operator' }]);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/cluster/enable`).send({ serverName: 'node-a' })).status, 403);
  const admin = await loggedInAgent(app);
  const res = await admin.post(`/api/servers/${serverId}/cluster/enable`).send({ serverName: 'node-a', httpsAddress: '10.0.0.1:8443' });
  assert.equal(res.status, 200);
  assert.deepEqual(factory.calls, [['config', { 'cluster.https_address': '10.0.0.1:8443' }], ['enable', 'node-a']]);
});

test('mint join token returns the token (admin only)', async () => {
  const { app, serverId } = await seededFB([{ username: 'op', role: 'operator' }]);
  const admin = await loggedInAgent(app);
  const res = await admin.post(`/api/servers/${serverId}/cluster/members`).send({ serverName: 'node-b' });
  assert.equal(res.status, 200);
  assert.equal(res.body.member, 'node-b');
  assert.equal(res.body.token, 'TOKEN-node-b');
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.post(`/api/servers/${serverId}/cluster/members`).send({ serverName: 'node-c' })).status, 403);
});

test('remove member calls deleteClusterMember with force flag (admin only)', async () => {
  const { app, factory, serverId } = await seededFB([{ username: 'op', role: 'operator' }]);
  const admin = await loggedInAgent(app);
  assert.equal((await admin.delete(`/api/servers/${serverId}/cluster/members/node-b`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['remove', 'node-b', false]);
  assert.equal((await admin.delete(`/api/servers/${serverId}/cluster/members/node-b?force=1`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['remove', 'node-b', true]);
  const op = await loggedInAgent(app, 'pw', 'op');
  assert.equal((await op.delete(`/api/servers/${serverId}/cluster/members/node-b`)).status, 403);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd incus-control && node --test test/cluster-api.test.js`
Expected: FAIL — the enable/members/remove routes don't exist yet.

- [ ] **Step 3a: Client methods (`lib/incusClient.js`)**

Add near the other cluster methods:
```js
    setServerConfig: (config) => call('PATCH', '/1.0', { config }),
    enableCluster: (serverName) => call('PUT', '/1.0/cluster', { server_name: serverName, enabled: true }),
    createClusterMember: (serverName) => call('POST', '/1.0/cluster/members', { server_name: serverName }),
    deleteClusterMember: (name, force = false) => call('DELETE', `/1.0/cluster/members/${enc(name)}${force ? '?force=1' : ''}`),
```

- [ ] **Step 3b: Routes (`routes/cluster.js`)**

Add the import (top): `import { isValidMemberName } from '../lib/validate.js';`
Add before `return router;`:
```js
  router.post('/api/servers/:serverId/cluster/enable', admin, asyncHandler(async (req, res) => {
    const serverName = ((req.body && req.body.serverName) || '').trim();
    const httpsAddress = ((req.body && req.body.httpsAddress) || '').trim();
    if (!isValidMemberName(serverName)) return res.status(400).json({ error: 'invalid member name' });
    const c = await clientFor(req, res); if (!c) return;
    const existing = await c.getCluster().catch(() => null);
    if (existing && existing.enabled) return res.status(409).json({ error: 'clustering is already enabled' });
    if (httpsAddress) await c.setServerConfig({ 'cluster.https_address': httpsAddress });
    await c.enableCluster(serverName);
    res.json({ ok: true });
  }));

  router.post('/api/servers/:serverId/cluster/members', admin, asyncHandler(async (req, res) => {
    const serverName = ((req.body && req.body.serverName) || '').trim();
    if (!isValidMemberName(serverName)) return res.status(400).json({ error: 'invalid member name' });
    const c = await clientFor(req, res); if (!c) return;
    const result = await c.createClusterMember(serverName);
    // Token field/format varies by Incus version; surface the best-known field, else the raw result.
    const token = (result && (result.join_token || result.token)) || result;
    res.json({ member: serverName, token });
  }));

  router.delete('/api/servers/:serverId/cluster/members/:member', admin, asyncHandler(async (req, res) => {
    const force = req.query.force === '1' || req.query.force === 'true';
    const c = await clientFor(req, res); if (!c) return;
    res.json(await c.deleteClusterMember(req.params.member, force));
  }));
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd incus-control && node --test test/cluster-api.test.js`
Expected: PASS. Then full suite `node --test` — expect all pass.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/routes/cluster.js incus-control/test/cluster-api.test.js
git commit -m "feat(incus-control): cluster enable + mint join token + remove member routes"
```

---

### Task 2: Frontend — enable / add-member (token + join helper) / remove

**Files:**
- Modify: `incus-control/public/index.html` (`#cluster-enable-dialog`, `#cluster-join-dialog`)
- Modify: `incus-control/public/app.js` (`loadCluster` branches, `openEnableCluster`/`doEnableCluster`, `openAddMember`/`doAddMember`, `removeMember`)
- Modify: `incus-control/public/styles.css`
- Test: `incus-control/test/cluster-b-ui.test.js`

**Interfaces:**
- Consumes: Task 1 routes; `api`, `escapeHtml`, `$`, `currentServer`, `toast`, `loadCluster`, `document.body.dataset.role`.
- Produces: `openEnableCluster`/`doEnableCluster`, `openAddMember`/`doAddMember`, `removeMember`; DOM `cluster-enable-dialog`, `cluster-join-dialog`, `cluster-enable-name`, `cluster-enable-addr`, `cluster-join-token`, `cluster-add-member`.

- [ ] **Step 1: Write the failing test**

Create `incus-control/test/cluster-b-ui.test.js`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('cluster formation controls are wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="cluster-enable-dialog"/);
  assert.match(html, /id="cluster-join-dialog"/);
  assert.match(js, /function doEnableCluster\(/);
  assert.match(js, /function doAddMember\(/);
  assert.match(js, /function removeMember\(/);
  assert.match(js, /\/cluster\/enable`/);
  assert.match(js, /\/cluster\/members`/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/cluster-b-ui.test.js`
Expected: FAIL.

- [ ] **Step 3a: Dialog markup (index.html)** — add near the other dialogs:
```html
    <dialog id="cluster-enable-dialog">
      <h2>Enable clustering</h2>
      <p class="muted">This turns this host into a single-member cluster. Other hosts can then join it.</p>
      <label>Cluster member name <input id="cluster-enable-name" placeholder="e.g. node-a" autocomplete="off" /></label>
      <label>Cluster address (host:port) <input id="cluster-enable-addr" placeholder="e.g. 10.0.0.1:8443" autocomplete="off" /></label>
      <label>Type <strong>enable</strong> to confirm: <input id="cluster-enable-confirm" autocomplete="off" /></label>
      <div class="snap-row"><button type="button" id="cluster-enable-cancel">Cancel</button><button type="button" id="cluster-enable-go" class="primary" disabled>Enable</button></div>
      <span id="cluster-enable-error" class="error"></span>
    </dialog>
    <dialog id="cluster-join-dialog">
      <h2>Add member — join instructions</h2>
      <p class="muted">Run this on the host you want to join (it must already be a registered, reachable Incus host). The app does not execute the join.</p>
      <ol>
        <li>On the joining host, run <code>incus admin init</code></li>
        <li>Choose “yes” to join an existing cluster, use this host's address, and paste the token below.</li>
      </ol>
      <label>Join token <textarea id="cluster-join-token" readonly rows="4"></textarea></label>
      <div class="snap-row"><button type="button" id="cluster-join-copy">Copy token</button><button type="button" id="cluster-join-close" class="primary">Done</button></div>
    </dialog>
```

- [ ] **Step 3b: loadCluster branches + functions (app.js)**

In `loadCluster`, replace the not-enabled branch body:
```js
  if (!data.enabled) {
    clusterMembers = [];
    const isAdmin = document.body.dataset.role === 'admin';
    view.innerHTML = `<div class="cluster-head"><h2>Cluster</h2></div><p class="muted">This server is a standalone Incus host (clustering is not enabled).</p>${isAdmin ? '<button class="primary" id="cluster-enable-btn" type="button">Enable clustering…</button>' : ''}`;
    $('#cluster-enable-btn')?.addEventListener('click', openEnableCluster);
    return;
  }
```
In the enabled branch, add an **Add member** button to the head (admin) and a **Remove** button per member card (admin). Change the `cluster-head` innerHTML to include (when `isAdmin`) `<button class="ghost" id="cluster-add-member" type="button">+ Add member</button>` next to Refresh, and in each admin `actions` block add `<button class="ghost compact danger" data-remove="${escapeHtml(m.name)}">Remove</button>`. After rendering, wire:
```js
  $('#cluster-add-member')?.addEventListener('click', openAddMember);
  document.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => removeMember(b.dataset.remove)));
```
Add the functions (near `memberAction`):
```js
function openEnableCluster() {
  $('#cluster-enable-name').value = ''; $('#cluster-enable-addr').value = ''; $('#cluster-enable-confirm').value = '';
  $('#cluster-enable-error').textContent = '';
  const go = $('#cluster-enable-go'); go.disabled = true;
  $('#cluster-enable-confirm').oninput = (e) => { go.disabled = e.target.value.trim() !== 'enable'; };
  go.onclick = doEnableCluster;
  $('#cluster-enable-cancel').onclick = () => $('#cluster-enable-dialog').close();
  $('#cluster-enable-dialog').showModal();
}
async function doEnableCluster() {
  const serverName = $('#cluster-enable-name').value.trim();
  const httpsAddress = $('#cluster-enable-addr').value.trim();
  try {
    await api('POST', `/api/servers/${currentServer}/cluster/enable`, { serverName, httpsAddress });
    $('#cluster-enable-dialog').close();
    toast('Clustering enabled.', 'success');
    await loadCluster();
  } catch (e) { $('#cluster-enable-error').textContent = e.message; }
}
async function openAddMember() {
  const name = prompt('New member name (the host that will join):');
  if (!name) return;
  try {
    const res = await api('POST', `/api/servers/${currentServer}/cluster/members`, { serverName: name.trim() });
    const token = typeof res.token === 'string' ? res.token : JSON.stringify(res.token, null, 2);
    $('#cluster-join-token').value = token;
    $('#cluster-join-copy').onclick = () => { navigator.clipboard?.writeText(token); toast('Token copied.', 'success'); };
    $('#cluster-join-close').onclick = () => $('#cluster-join-dialog').close();
    $('#cluster-join-dialog').showModal();
  } catch (e) { toast(e.message, 'error'); }
}
async function removeMember(member) {
  if (!confirm(`Remove member ${member} from the cluster? Evacuate it first if it still runs instances.`)) return;
  try { await api('DELETE', `/api/servers/${currentServer}/cluster/members/${encodeURIComponent(member)}`); toast(`${member} removed.`, 'success'); await loadCluster(); }
  catch (e) { toast(`${e.message} — evacuate the member first, or it may need force-removal.`, 'error'); }
}
```
doDoAddMember/token: the displayed token is whatever Incus returned (format confirmed on first real use).

- [ ] **Step 3c: CSS (styles.css)** — minor:
```css
#cluster-join-token{width:100%;font-family:monospace;font-size:12px}
#cluster-enable-dialog label,#cluster-join-dialog label{display:block;margin:8px 0}
```

- [ ] **Step 4: Run checks**

Run: `cd incus-control && node --test test/cluster-b-ui.test.js && node --check public/app.js`
Expected: PASS; `node --check` clean. Then full suite `node --test` — expect all pass.

- [ ] **Step 5: Commit**
```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/cluster-b-ui.test.js
git commit -m "feat(incus-control): cluster enable + add-member (token/join helper) + remove UI"
```

---

### Task 3: Docs — CHANGELOG, ROADMAP, version bump

**Files:** `incus-control/CHANGELOG.md`, `incus-control/ROADMAP.md`, `incus-control/package.json`

- [ ] **Step 1: CHANGELOG** (new top block):
```markdown
## v0.2.0-alpha.30 — Cluster Management (Phase B)

- Admins can enable clustering on a host and mint join tokens from the app; removing a member is done via the API (evacuate first).
- Joining a host stays a guided CLI helper: the app shows the join token and the `incus admin init` steps to run on the joining host (it never executes the destructive join).
- Completes the Cluster Management epic.
```

- [ ] **Step 2: ROADMAP** — update the Cluster Management epic:
```markdown
- Phase B — form/grow clusters (enable, mint join tokens, remove members; join via CLI helper) — ✅ Delivered (v0.2.0-alpha.30)
```

- [ ] **Step 3: Version bump** — `package.json` `0.2.0-alpha.29` → `0.2.0-alpha.30`.

- [ ] **Step 4: Run the full suite** — `cd incus-control && node --test` — expect all pass.

- [ ] **Step 5: Commit**
```bash
git add incus-control/CHANGELOG.md incus-control/ROADMAP.md incus-control/package.json
git commit -m "docs(incus-control): cluster Phase B changelog + roadmap + version bump"
```

---

## Delivery (after all tasks merge to main)

Build/push `:v39` + bump `k8s/incus-control/deployment.yaml` :v38 → :v39, same GitOps path. User-gated. **Confirm the enable/token API shapes on first real use** against a throwaway host (the join step is CLI-driven, so no destructive app code); adjust `enableCluster`/`createClusterMember` if the version differs.
