# Cluster Member Incus Version Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show each cluster member's Incus daemon version on the Cluster page, reusing the per-member version data the Update Awareness feature already computes and caches daily — no new Incus API calls.

**Architecture:** `lib/clusterView.js`'s `normalizeMember(member, state, version)` gains an optional third parameter and includes it in its output as `incusVersion`. `routes/cluster.js`'s `GET /api/servers/:serverId/cluster` handler fetches the updates snapshot once per request (`getUpdatesStore().snapshot()`), reads `daemon[serverId].members` (a `{memberName: version}` map already populated by the existing `updateScanner`), and passes each member's version into `normalizeMember`. `clusterRoutes(...)` gains a `getUpdatesStore` dependency, threaded from `server.js` the same way `getUpdatesStore`/`getBackupStore` were threaded into `assistantRoutes(...)` in an earlier phase. The frontend adds one more metric tile to each cluster member card.

**Tech Stack:** Node.js/Express (ESM, no build step); vanilla DOM JS (`public/app.js`, classic script) for the frontend; `node --test` for all automated tests.

## Global Constraints

- No new Incus API calls — the version data source is the existing `updatesStore`, already populated daily by `updateScanner` (`lib/updateScanner.js`'s `saveDaemonScan`), never fetched fresh in this route.
- A member with no cached version yet (scanner hasn't run, or the member wasn't part of the last scan) shows as unavailable rather than erroring — `''`/undefined, not a thrown exception.
- No new dependencies, no build step.

---

### Task 1: Backend — thread version data into cluster members

**Files:**
- Modify: `lib/clusterView.js` (`normalizeMember`)
- Modify: `routes/cluster.js` (`GET /api/servers/:serverId/cluster`, `clusterRoutes` signature)
- Modify: `server.js` (the `clusterRoutes(...)` call site)
- Test: `test/clusterView.test.js`, `test/cluster-api.test.js`

**Interfaces:**
- Produces: `normalizeMember(member, state, version)` now returns `{..., incusVersion: string}` (empty string when `version` is omitted/falsy) — consumed by Task 2's frontend rendering.

- [ ] **Step 1: Write the failing `normalizeMember` test**

Add to `test/clusterView.test.js` (append after the existing tests):

```javascript
test('normalizeMember includes incusVersion when provided, empty string when not', () => {
  const withVersion = normalizeMember({ server_name: 'node-a', status: 'Online' }, null, '7.3.0');
  assert.equal(withVersion.incusVersion, '7.3.0');
  const withoutVersion = normalizeMember({ server_name: 'node-b', status: 'Online' }, null);
  assert.equal(withoutVersion.incusVersion, '');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/clusterView.test.js`
Expected: FAIL — `withVersion.incusVersion` is `undefined`, not `'7.3.0'`.

- [ ] **Step 3: Update `normalizeMember`**

Replace `lib/clusterView.js` in full:

```javascript
// Pure normalizer for a cluster member + its state (member state may be missing when
// the member is offline). No I/O — unit-tested here, consumed by routes/cluster.js.
export function normalizeMember(member = {}, state = null, version = '') {
  const info = (state && state.sysinfo) || {};
  const total = Number(info.total_ram) || 0;
  const free = Number(info.free_ram) || 0;
  return {
    name: member.server_name || member.name || '',
    url: member.url || '',
    status: member.status || 'Unknown',
    available: String(member.status || '').trim().toLowerCase() === 'online',
    roles: Array.isArray(member.roles) ? member.roles : [],
    architecture: member.architecture || '',
    message: member.message || '',
    cpuThreads: Number(info.cpu_threads) || 0,
    memoryTotal: total,
    memoryUsed: total ? Math.max(0, total - free) : 0,
    incusVersion: version || '',
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/clusterView.test.js`
Expected: PASS, all tests in the file green.

- [ ] **Step 5: Write the failing route-level test**

Add to `test/cluster-api.test.js` (append after the existing `GET cluster lists members...` test):

```javascript
test('GET cluster includes each member\'s cached Incus version from the updates snapshot', async () => {
  const { createUpdatesStore } = await import('../lib/updatesStore.js');
  const { app, dir, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const updatesStore = createUpdatesStore(`${dir}/updates.json`);
  await updatesStore.saveDaemonScan({ [serverId]: { version: '7.0.1', outdated: true, mismatched: false, members: { 'node-a': '7.0.1', 'node-b': '7.3.0' } } });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${serverId}/cluster`);
  assert.equal(res.status, 200);
  const a = res.body.members.find((m) => m.name === 'node-a');
  const b = res.body.members.find((m) => m.name === 'node-b');
  assert.equal(a.incusVersion, '7.0.1');
  assert.equal(b.incusVersion, '7.3.0');
});

test('GET cluster tolerates no cached version data at all (scanner has not run yet)', async () => {
  const { app, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.get(`/api/servers/${serverId}/cluster`);
  assert.equal(res.status, 200);
  const a = res.body.members.find((m) => m.name === 'node-a');
  assert.equal(a.incusVersion, '');
});
```

This requires `seeded(...)` (the existing helper at the top of the file) to also return `dir`. Its current definition is:

```javascript
async function seeded(users) {
  const factory = fakeFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}
```

Change it to also destructure and return `dir` (which `makeApp`'s return object already includes):

```javascript
async function seeded(users) {
  const factory = fakeFactory();
  const { app, dir } = await makeApp({ users, clientFactory: factory });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id, dir };
}
```

Check every existing call site of `seeded(...)` in this file still destructures only the fields it needs (adding a new returned field is backward-compatible and should not require changing other tests).

- [ ] **Step 6: Run tests to verify they fail**

Run: `cd incus-control && node --test test/cluster-api.test.js`
Expected: FAIL — both new tests get `incusVersion: undefined` (or the second test errors if `seeded` doesn't yet return `dir`).

- [ ] **Step 7: Update `routes/cluster.js`**

Change the `export function clusterRoutes({ ... })` signature (search for `export function clusterRoutes`):

```javascript
export function clusterRoutes({ getServerStore, clientFactory, discoverFingerprint, getUpdatesStore }) {
```

Change the `GET /api/servers/:serverId/cluster` handler body:

```javascript
  router.get('/api/servers/:serverId/cluster', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); if (!c) return;
    const cluster = await c.getCluster().catch(() => ({ enabled: false }));
    if (!cluster || !cluster.enabled) return res.json({ enabled: false });
    const raw = await c.listClusterMembers().catch(() => []);
    const memberVersions = (await getUpdatesStore().snapshot()).daemon[req.params.serverId]?.members || {};
    const members = await Promise.all((Array.isArray(raw) ? raw : []).map(async (m) => {
      const name = m.server_name || m.name;
      const state = await c.getClusterMemberState(name).catch(() => null);
      return normalizeMember(m, state, memberVersions[name]);
    }));
    res.json({ enabled: true, members });
  }));
```

- [ ] **Step 8: Wire `getUpdatesStore` in `server.js`**

Find the `clusterRoutes(...)` call (search for `app.use(clusterRoutes(`):

```javascript
  app.use(clusterRoutes({ getServerStore, clientFactory: resolvedClientFactory, discoverFingerprint: resolvedDiscoverFingerprint }));
```

Add `getUpdatesStore: () => updatesStore`:

```javascript
  app.use(clusterRoutes({ getServerStore, clientFactory: resolvedClientFactory, discoverFingerprint: resolvedDiscoverFingerprint, getUpdatesStore: () => updatesStore }));
```

(`updatesStore` already exists as a local variable earlier in this same function, already passed the same way to other routes — confirm this by reading the surrounding code before editing, do not declare a new variable.)

- [ ] **Step 9: Run tests to verify they pass**

Run: `cd incus-control && node --test test/cluster-api.test.js test/clusterView.test.js`
Expected: PASS, all green.

- [ ] **Step 10: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 11: Commit**

```bash
cd incus-control && git add lib/clusterView.js routes/cluster.js server.js test/clusterView.test.js test/cluster-api.test.js
git commit -m "feat(incus-control): include cached Incus version per cluster member"
```

---

### Task 2: Frontend — show the version on each member card

**Files:**
- Modify: `public/app.js` (`loadCluster`)
- Modify: `test/cluster-ui.test.js`

**Interfaces:**
- Consumes: `m.incusVersion` from the `GET /api/servers/:serverId/cluster` response (Task 1).

- [ ] **Step 1: Add the failing static assertion**

In `test/cluster-ui.test.js`, add to the existing test:

```javascript
  assert.match(js, /Incus version/);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/cluster-ui.test.js`
Expected: FAIL — no such text exists yet in `app.js`.

- [ ] **Step 3: Add the metric tile**

In `public/app.js`'s `loadCluster` function, find the `cards` template line (search for `<div class="fleet-metrics">`):

```javascript
    return `<article class="cluster-card"><header><h3>${escapeHtml(m.name)}</h3><span class="fleet-dot ${online ? 'good' : 'risk'}"></span></header><div class="fleet-metrics"><div><span>Status</span><strong>${escapeHtml(m.status)}</strong></div><div><span>Roles</span><strong>${escapeHtml(m.roles.join(', ') || '—')}</strong></div><div><span>Instances</span><strong>${Number(counts[m.name] || 0)}</strong></div><div><span>CPU threads</span><strong>${Number(m.cpuThreads)}</strong></div><div><span>Memory</span><strong>${memPct}%</strong></div></div>${actions}</article>`;
```

Replace with (adding one more `<div>` tile for Incus version, right after Memory):

```javascript
    return `<article class="cluster-card"><header><h3>${escapeHtml(m.name)}</h3><span class="fleet-dot ${online ? 'good' : 'risk'}"></span></header><div class="fleet-metrics"><div><span>Status</span><strong>${escapeHtml(m.status)}</strong></div><div><span>Roles</span><strong>${escapeHtml(m.roles.join(', ') || '—')}</strong></div><div><span>Instances</span><strong>${Number(counts[m.name] || 0)}</strong></div><div><span>CPU threads</span><strong>${Number(m.cpuThreads)}</strong></div><div><span>Memory</span><strong>${memPct}%</strong></div><div><span>Incus version</span><strong>${escapeHtml(m.incusVersion || 'unknown')}</strong></div></div>${actions}</article>`;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/cluster-ui.test.js`
Expected: PASS.

- [ ] **Step 5: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 6: Commit**

```bash
cd incus-control && git add public/app.js test/cluster-ui.test.js
git commit -m "feat(incus-control): show Incus version on each cluster member card"
```

---

### Task 3: Deploy and verify

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 2: Build, push, deploy**

Same pattern as every prior release: build the next `incus-control:vNN` tag, push, merge to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`'s image tag, push `main`, ArgoCD hard-refresh (`kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite`), poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Using a throwaway admin (create via `lib/userStore.js` through `kubectl exec`; delete when done), through the real HTTP API, against the real "Incus Cluster" server (3 real members, already known from prior sessions to be on daemon version `7.0.1`, outdated relative to upstream):

1. `GET /api/servers/:id/cluster` — confirm each of the 3 real members (`Incus-Master`, `Incus-Test01`, `Incus-Test02`) now includes `incusVersion` matching the known real value (`7.0.1`), sourced from the already-populated `updates.json` cache (no new live Incus calls should be needed — confirm this holds even if genuinely offline/unreachable in a way that would break a live per-member version fetch, though this cluster is expected to be reachable at verify time).
2. Confirm `GET /` serves the "Incus version" label text in the Cluster page markup.
3. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: Cluster page now shows each member's cached Incus daemon version on `:vNN` — reuses the existing `updates.json` per-member version data (populated daily by `updateScanner`, already existed but was never surfaced in this UI, closing a gap noted since the original Update Awareness Phase 1 feature), threaded into `routes/cluster.js` via a new `getUpdatesStore` dependency on `clusterRoutes(...)` (same threading pattern as `assistantRoutes`'s `getUpdatesStore`/`getBackupStore`). No new Incus API calls — deliberately a cache read, not a live fetch, since versions rarely change more than once a day. Record what the live verification in Step 3 actually found.
