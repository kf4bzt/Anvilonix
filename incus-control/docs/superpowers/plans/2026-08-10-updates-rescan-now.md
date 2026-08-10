# Updates "Rescan Now" Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a manual "Rescan now" trigger to the Updates center so daemon-version/image-freshness/guest-update data can be refreshed on demand, instead of only once every 24 hours (or on pod restart).

**Architecture:** `lib/updateScanner.js`'s `tick()` — the exact function the daily timer already calls, fleet-wide, covering daemon version + image freshness + guest updates in one pass — is already exposed on the object `createUpdateScanner(...)` returns; no scanner changes needed. A new route, `POST /api/updates/rescan`, awaits `updateScanner.tick()` then returns the fresh snapshot. `updateRoutes(...)` gains a `getUpdateScanner` dependency, threaded from `server.js` the same way other stores/scanners have been threaded into routes in prior phases. The frontend adds a "Rescan now" button to the Updates center, mirroring the existing per-instance "Check now" button's exact disable/toast/error pattern.

**Tech Stack:** Node.js/Express (ESM, no build step); vanilla DOM JS (`public/app.js`, classic script) for the frontend; `node --test` for all automated tests.

## Global Constraints

- Reuses `updateScanner.tick()` verbatim — no new scan logic, no duplicated daemon/image/guest-update code.
- The route is operator-gated, matching the existing per-instance `POST .../check-updates` route's role level (this triggers real work against real servers, same tier as that route).
- No client-side polling loop or job queue — this is a synchronous fire-and-await request, same approach the existing per-instance button already uses. Under bad conditions (slow/unresponsive guest during the guest-update portion) this can take a while; that's inherent to reusing the real scan and is not something this plan works around.
- No new dependencies, no build step.

---

### Task 1: Backend — `POST /api/updates/rescan`

**Files:**
- Modify: `routes/updates.js` (`updateRoutes`, new route)
- Modify: `server.js` (the `updateRoutes(...)` call site)
- Modify: `test/_agent.js` (`makeApp` needs a safe default for `fetchLatestIncusVersion` — see Step 3 below, this is required test infrastructure, not scope creep: no existing test exercises `updateScanner.tick()` via HTTP, so nothing currently depends on `createApp`'s real-network default, but this task's own new test would silently make a real network call without this fix)
- Test: `test/updates-api.test.js`

**Interfaces:**
- Produces: `POST /api/updates/rescan` → `200 {latestIncusVersion, daemon, images, guestUpdates}` (the same shape `GET /api/updates` already returns, freshly computed).

- [ ] **Step 1: Write the failing test**

Add to `test/updates-api.test.js` (append after the existing test):

```javascript
test('POST /api/updates/rescan triggers a fresh scan and returns the updated snapshot; operator-gated', async () => {
  const client = {
    serverInfo: async () => ({ environment: { server_version: '7.3.0' } }),
    getCluster: async () => ({ enabled: false }),
    listInstances: async () => [],
  };
  const { app } = await makeApp({
    users: [{ username: 'val', role: 'viewer' }, { username: 'op', role: 'operator' }],
    clientFactory: async () => client,
    fetchLatestIncusVersion: async () => ({ version: '7.3.0', checkedAt: new Date().toISOString() }),
  });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.post('/api/updates/rescan')).status, 403);
  const op = await loggedInAgent(app, 'pw', 'op');
  const res = await op.post('/api/updates/rescan');
  assert.equal(res.status, 200);
  assert.equal(res.body.daemon[srv.body.id].version, '7.3.0');
  assert.equal(res.body.daemon[srv.body.id].outdated, false);
  const after = await admin.get('/api/updates');
  assert.equal(after.body.daemon[srv.body.id].version, '7.3.0');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/updates-api.test.js`
Expected: FAIL — `404` (route doesn't exist), or the `fetchLatestIncusVersion` override is silently ignored and the test hangs/fails on a real network call (see Step 3).

- [ ] **Step 3: Add a safe `fetchLatestIncusVersion` default to `test/_agent.js`**

In `test/_agent.js`, `makeApp`'s current signature and `createApp(...)` call are:

```javascript
export async function makeApp({ users = [], clientFactory = () => ({}), cephClientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, postWebhook, resolveAssistant, buildSnapshot, synthesizeSpeech } = {}) {
  ...
  return { app: createApp({ configPath, usersPath, serversPath, templatesPath, operationalDataPath, backupDataPath, clientFactory, cephClientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, alertDataPath, updatesDataPath, postWebhook, assistantConfigDataPath, resolveAssistant, buildSnapshot, synthesizeSpeech }), configPath, serversPath, operationalDataPath, dir };
}
```

`createApp`'s own default for `fetchLatestIncusVersion` (when the caller passes `undefined`, which is what happens today since `makeApp` never threads this parameter at all) is `realFetchLatestIncusVersion` — a real network call. Add `fetchLatestIncusVersion` to `makeApp`'s destructured parameters with a safe default, and thread it through:

```javascript
export async function makeApp({ users = [], clientFactory = () => ({}), cephClientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, postWebhook, resolveAssistant, buildSnapshot, synthesizeSpeech, fetchLatestIncusVersion = async () => null } = {}) {
```

```javascript
  return { app: createApp({ configPath, usersPath, serversPath, templatesPath, operationalDataPath, backupDataPath, clientFactory, cephClientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, alertDataPath, updatesDataPath, postWebhook, assistantConfigDataPath, resolveAssistant, buildSnapshot, synthesizeSpeech, fetchLatestIncusVersion }), configPath, serversPath, operationalDataPath, dir };
```

The default `async () => null` matches `lib/updateScanner.js`'s own tolerant handling of a falsy `fetchLatestVersion()` result (falls back to the cached `latestIncusVersion` or `''`) — safe, no network access, and every existing test that doesn't override this parameter keeps working unchanged (they never previously depended on this value being populated).

- [ ] **Step 4: Implement the route**

In `routes/updates.js`, replace the file in full:

```javascript
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

export function updateRoutes({ getUpdatesStore, getUpdateScanner }) {
  const router = Router();
  const operator = requireRole('operator');
  router.get('/api/updates', asyncHandler(async (_req, res) => {
    res.json(await getUpdatesStore().snapshot());
  }));
  router.post('/api/updates/rescan', operator, asyncHandler(async (_req, res) => {
    await getUpdateScanner().tick();
    res.json(await getUpdatesStore().snapshot());
  }));
  return router;
}
```

- [ ] **Step 5: Wire `getUpdateScanner` in `server.js`**

Find the `updateRoutes(...)` call (search for `app.use(updateRoutes(`):

```javascript
  app.use(updateRoutes({ getUpdatesStore: () => updatesStore }));
```

Change to:

```javascript
  app.use(updateRoutes({ getUpdatesStore: () => updatesStore, getUpdateScanner: () => updateScanner }));
```

(`updateScanner` already exists as a local variable earlier in this same function, declared before this call site — confirm this by reading the surrounding code before editing, do not declare a new variable. If `updateRoutes(...)` is called BEFORE `const updateScanner = createUpdateScanner(...)` in the current file, move the `updateRoutes(...)` call to after the scanner's declaration instead of reordering the scanner's own declaration.)

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd incus-control && node --test test/updates-api.test.js`
Expected: PASS, all tests in the file green.

- [ ] **Step 7: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail — in particular confirm no test suddenly takes noticeably longer or times out (which would indicate a real network call slipped through).

- [ ] **Step 8: Commit**

```bash
cd incus-control && git add routes/updates.js server.js test/_agent.js test/updates-api.test.js
git commit -m "feat(incus-control): add POST /api/updates/rescan for on-demand update scans"
```

---

### Task 2: Frontend — "Rescan now" button

**Files:**
- Modify: `public/app.js` (`loadUpdatesCenter`, new click handler)
- Modify: `test/updates-ui.test.js` (the existing file covering Updates-center markup/behavior)

**Interfaces:**
- Consumes: `POST /api/updates/rescan` from Task 1.

- [ ] **Step 1: Add the button markup + failing assertion**

In `public/app.js`'s `loadUpdatesCenter`, find the `$('#center-overview').innerHTML = ...` line (search for `centerMetric('Latest Incus release'`) and add a button + message span immediately after the closing `</div>` of the metrics grid, before the (already-existing) disclosure paragraph. The current line is:

```javascript
  $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Latest Incus release', latest, 'From GitHub, checked daily')}${centerMetric('Servers outdated', String(outdatedCount), 'Behind the latest release')}${centerMetric('Version mismatches', String(mismatchedCount), 'Cluster members disagree')}${centerMetric('Images outdated', String(outdatedImageCount), 'Instances running a stale build')}${centerMetric('Instances with pending updates', String(pendingGuestUpdateCount), 'Guest package updates available')}</div>${assistantEnabled ? '<p class="muted">Explanations are generated by the configured AI provider\'s API — the selected row is sent for processing.</p>' : ''}`;
```

Replace with:

```javascript
  const canRescan = ['operator', 'admin'].includes(document.body.dataset.role);
  $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Latest Incus release', latest, 'From GitHub, checked daily')}${centerMetric('Servers outdated', String(outdatedCount), 'Behind the latest release')}${centerMetric('Version mismatches', String(mismatchedCount), 'Cluster members disagree')}${centerMetric('Images outdated', String(outdatedImageCount), 'Instances running a stale build')}${centerMetric('Instances with pending updates', String(pendingGuestUpdateCount), 'Guest package updates available')}</div>${canRescan ? `<div class="snap-row"><button type="button" id="updates-rescan" class="ghost compact">Rescan now</button><span id="updates-rescan-msg" class="metric-note"></span></div>` : ''}${assistantEnabled ? '<p class="muted">Explanations are generated by the configured AI provider\'s API — the selected row is sent for processing.</p>' : ''}`;
  $('#updates-rescan')?.addEventListener('click', async () => {
    const btn = $('#updates-rescan'); const msg = $('#updates-rescan-msg');
    if (msg) msg.textContent = 'Scanning…';
    btn.disabled = true;
    try {
      await api('POST', '/api/updates/rescan');
      toast('Update scan refreshed.', 'success');
      await loadUpdatesCenter();
    } catch (e) {
      if (msg) msg.textContent = e.message; else alert(e.message);
    } finally {
      const stillThere = $('#updates-rescan'); if (stillThere) stillThere.disabled = false;
    }
  });
```

(The `stillThere` re-lookup in `finally` guards against `loadUpdatesCenter()`'s own success path already having replaced `#center-overview`'s innerHTML — including a fresh, already-enabled `#updates-rescan` button — by the time this handler's `finally` runs; re-disabling a stale detached button reference would be harmless but re-enabling the WRONG element could be confusing, so this checks the live DOM instead of reusing the closure's `btn` reference for the enable step.)

- [ ] **Step 2: Run test to verify it fails, then implement, then passes**

Add a new test to `test/updates-ui.test.js` (append after the existing tests):

```javascript
test('Updates center has a "Rescan now" control wired to the on-demand rescan route, gated to operator/admin', () => {
  assert.match(js, /id="updates-rescan"/);
  assert.match(js, /\/api\/updates\/rescan/);
  assert.match(js, /\['operator', 'admin'\]\.includes\(document\.body\.dataset\.role\)/);
});
```

Run: `cd incus-control && node --test test/updates-ui.test.js`
Expected: FAIL before Step 1's code exists, PASS after.

- [ ] **Step 3: Run the full suite**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 4: Commit**

```bash
cd incus-control && git add public/app.js test/updates-ui.test.js
git commit -m "feat(incus-control): add Rescan now button to the Updates center"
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

Using a throwaway admin (create via `lib/userStore.js` through `kubectl exec`; delete when done), through the real HTTP API, against the real "Incus Cluster" server (now genuinely on Incus `7.3` per this session's earlier pod-restart-triggered rescan):

1. Confirm `GET /` (well, `/app.js`) serves the new `#updates-rescan` markup.
2. `POST /api/updates/rescan` as the throwaway admin — confirm `200` and that the response's `daemon` entry for this server still correctly shows the real, current, non-outdated version (proving the manual trigger genuinely re-scans rather than returning stale cached data).
3. Confirm a viewer role gets `403` on the same endpoint.
4. Clean up the throwaway admin exactly as in every prior verification.

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md`: added a manual "Rescan now" trigger (`POST /api/updates/rescan`, operator-gated) to the Updates center on `:vNN`, prompted by the user updating their real Incus hosts and finding the panel still showed the old cached version (the daily-tick-only scanner had no manual trigger before this). Reuses `updateScanner.tick()` verbatim — no new scan logic. Also fixed a latent test-infrastructure gap while adding this: `test/_agent.js`'s `makeApp` never threaded `fetchLatestIncusVersion`, so any test that ended up exercising `updateScanner.tick()` would have silently made a real network call — added a safe no-op default. Record what the live verification in Step 3 actually found.
