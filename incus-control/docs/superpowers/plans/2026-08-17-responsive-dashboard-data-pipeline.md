# Responsive Dashboard Data Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace overlapping dashboard requests with one cached snapshot, make browser polling non-overlapping and visibility-aware, and bound ordinary Incus requests with safe deadlines.

**Architecture:** A focused snapshot assembler gathers each Incus datum once and derives the existing dashboard, confidence, and recovery projections. A per-server cache coalesces concurrent generations for ten seconds, while a browser polling controller fetches the envelope only when a dashboard view is visible. The existing pinned transport gains explicit header and total deadlines without changing certificate verification or backup streaming.

**Tech Stack:** Node.js 22 ESM, Express 4, browser-native JavaScript, `node:test`, Supertest

**Spec:** `docs/superpowers/specs/2026-08-17-responsive-dashboard-data-pipeline-design.md`

## Global Constraints

- Preserve all existing specialist endpoints and response formats.
- Preserve confidence scoring formulas and certificate fingerprint verification.
- Use a ten-second dashboard snapshot TTL.
- Limit per-instance snapshot reads to four concurrent calls per server.
- Poll at ten seconds after success and back off through 20, 40, then 60 seconds after consecutive failures.
- Use an eight-second response-header deadline and a thirty-second total deadline for ordinary Incus JSON requests.
- Do not change the backup export timeout or add TLS connection reuse.
- Never log instance names, addresses, credentials, or request bodies as performance metadata.

---

## File map

- Create `lib/dashboardSnapshot.js`: gather and normalize one server's shared dashboard inputs.
- Create `lib/dashboardSnapshotCache.js`: TTL cache, request coalescing, invalidation, and cache-result metadata.
- Create `routes/dashboardSnapshot.js`: authenticated HTTP adapter and `Server-Timing` response header.
- Create `public/dashboardPoller.js`: isolated self-scheduling browser polling state machine.
- Create `test/dashboard-snapshot.test.js`: assembler behavior and deduplication tests.
- Create `test/dashboard-snapshot-cache.test.js`: cache/coalescing tests.
- Create `test/dashboard-snapshot-api.test.js`: endpoint/authentication tests.
- Create `test/dashboard-poller.test.js`: polling lifecycle tests.
- Modify `lib/overview.js`: expose confidence derivation from preloaded inputs without changing formulas.
- Modify `server.js`: construct cache, mount route, and pass invalidation dependencies.
- Modify `routes/instances.js`, `routes/snapshots.js`, and `routes/resourceMgmt.js`: invalidate affected server snapshots following successful writes.
- Modify `public/app.js`: consume the snapshot and use the polling controller.
- Modify `lib/incusTransport.js`: ordinary JSON-request deadlines.
- Modify existing transport, route, confidence, static-asset, and UI tests where dependency signatures change.

### Task 1: Snapshot assembler and shared confidence derivation

**Files:**
- Create: `lib/dashboardSnapshot.js`
- Modify: `lib/overview.js`
- Create: `test/dashboard-snapshot.test.js`
- Modify: `test/overview.test.js`

**Interfaces:**
- Produces: `buildDashboardSnapshot({ client, server, guestUpdatesByInstance, getBackupSchedule, clock, snapshotConcurrency }) -> Promise<DashboardSnapshot>`.
- Produces: `evaluateConfidenceFromInputs({ instances, host, snapshotsByInstance, placementRisk, guestUpdatesByInstance }) -> { infrastructure, workloads }`.
- `DashboardSnapshot` contains `{ generatedAt, instances, health, resources, confidence, recovery }` exactly as defined in the spec.

- [ ] **Step 1: Add failing tests for one-fetch assembly and optional degradation**

Create fake client methods with counters and two instances. Assert `listInstances`, `getResources`, `listStoragePools`, `listNetworks`, `listProfiles`, `listImages`, and each `listSnapshots(name)` are called once. Assert a rejected `listProfiles` produces `resources.profiles === 0`, while a rejected `listInstances` rejects the whole build.

```js
test('buildDashboardSnapshot fetches shared inputs once', async () => {
  const { client, calls } = fakeDashboardClient();
  const result = await buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
    guestUpdatesByInstance: {},
    getBackupSchedule: async (_serverId, name) => ({ enabled: name === 'web' }),
    clock: () => Date.parse('2026-08-17T12:00:00Z'),
  });
  assert.equal(calls.listInstances, 1);
  assert.deepEqual(calls.listSnapshots, ['web', 'db']);
  assert.equal(result.generatedAt, '2026-08-17T12:00:00.000Z');
  assert.deepEqual(Object.keys(result.recovery).sort(), ['db', 'web']);
});
```

- [ ] **Step 2: Run the new assembler tests and confirm RED**

Run: `node --test test/dashboard-snapshot.test.js`

Expected: FAIL because `lib/dashboardSnapshot.js` does not exist.

- [ ] **Step 3: Extract confidence derivation from preloaded inputs**

Add `evaluateConfidenceFromInputs` to `lib/overview.js`. Keep `evaluateServerConfidence` as a compatibility wrapper that loads inputs and delegates to the new function. The extracted function must call the existing `calculateWorkloadConfidence` and `calculateInfrastructureConfidence` without modifying their arguments or formulas.

```js
export function evaluateConfidenceFromInputs({ instances, host, snapshotsByInstance, placementRisk = null, guestUpdatesByInstance = {} }) {
  const workloads = instances.map((instance) => ({
    name: instance.name,
    category: instance.category,
    status: instance.status,
    confidence: calculateWorkloadConfidence({
      instance,
      snapshots: snapshotsByInstance[instance.name] || [],
      host,
      guestUpdate: guestUpdatesByInstance[instance.name],
    }),
  }));
  return { infrastructure: calculateInfrastructureConfidence(workloads, placementRisk), workloads };
}
```

- [ ] **Step 4: Implement bounded snapshot assembly**

Implement a local `mapLimit(items, limit, fn)` worker loop with a default limit of four. Fetch essential instances directly; wrap optional calls in `.catch()` fallbacks. Normalize instances with `projectInstance`, pools with `normalizePool`, health with `normalizeHostResources`, and snapshots with `normalizeSnapshot`. Load backup schedules in the same bounded per-instance worker.

- [ ] **Step 5: Run assembler and overview tests and confirm GREEN**

Run: `node --test test/dashboard-snapshot.test.js test/overview.test.js test/confidenceEngine.test.js`

Expected: all tests pass and the call counters remain exactly one per shared input.

- [ ] **Step 6: Commit Task 1**

```bash
git add lib/dashboardSnapshot.js lib/overview.js test/dashboard-snapshot.test.js test/overview.test.js
git commit -m "feat: assemble shared dashboard snapshots"
```

### Task 2: Per-server snapshot cache and request coalescing

**Files:**
- Create: `lib/dashboardSnapshotCache.js`
- Create: `test/dashboard-snapshot-cache.test.js`

**Interfaces:**
- Produces: `createDashboardSnapshotCache({ generate, ttlMs = 10000, clock = () => Date.now() })`.
- Cache methods: `get(serverId, { force = false } = {}) -> Promise<{ value, status, durationMs }>` where `status` is `hit`, `coalesced`, or `generated`; `invalidate(serverId)`; `clear()`.

- [ ] **Step 1: Write failing cache tests**

Cover fresh hits, TTL regeneration, `force: true`, concurrent coalescing, invalidation, and rejection recovery. Use a deferred promise to prove two simultaneous callers invoke `generate` once and receive statuses `generated` and `coalesced`.

```js
const first = cache.get('s1');
const second = cache.get('s1');
assert.equal(generateCalls, 1);
resolveGeneration({ generatedAt: 'now' });
assert.equal((await first).status, 'generated');
assert.equal((await second).status, 'coalesced');
```

- [ ] **Step 2: Run cache tests and confirm RED**

Run: `node --test test/dashboard-snapshot-cache.test.js`

Expected: FAIL because `createDashboardSnapshotCache` is unavailable.

- [ ] **Step 3: Implement the cache**

Use separate `values` and `inFlight` maps. Check `inFlight` before `force`, because a forced caller must still coalesce with an active generation. Delete the in-flight entry in `finally`. Only replace `values` after successful generation.

- [ ] **Step 4: Run cache tests and confirm GREEN**

Run: `node --test test/dashboard-snapshot-cache.test.js`

Expected: all cache tests pass, including a successful call after a rejected generation.

- [ ] **Step 5: Commit Task 2**

```bash
git add lib/dashboardSnapshotCache.js test/dashboard-snapshot-cache.test.js
git commit -m "feat: coalesce dashboard snapshot requests"
```

### Task 3: Snapshot endpoint, timing metadata, and cache invalidation

**Files:**
- Create: `routes/dashboardSnapshot.js`
- Create: `test/dashboard-snapshot-api.test.js`
- Modify: `server.js`
- Modify: `routes/instances.js`
- Modify: `routes/snapshots.js`
- Modify: `routes/resourceMgmt.js`
- Modify: affected route tests under `test/`

**Interfaces:**
- Consumes: cache `get(serverId, { force })` and `invalidate(serverId)` from Task 2.
- Produces: `dashboardSnapshotRoutes({ getServerStore, getDashboardSnapshotCache })`.
- Mutation route factories gain optional `invalidateDashboard = () => {}` dependencies so isolated tests remain concise.

- [ ] **Step 1: Write failing endpoint tests**

Test unauthenticated `401`, unknown server `404`, normal snapshot response, `?refresh=1` passing `force: true`, and `Server-Timing` containing `dashboard;dur=<number>` and `cache;desc="hit|coalesced|generated"`.

- [ ] **Step 2: Run endpoint tests and confirm RED**

Run: `node --test test/dashboard-snapshot-api.test.js`

Expected: FAIL with endpoint `404` or missing route module.

- [ ] **Step 3: Mount the cache and endpoint**

Construct one cache in `createApp`. Its generator resolves the server, client, guest-update slice, and backup schedule dependency before calling `buildDashboardSnapshot`. Store it on `app.locals.dashboardSnapshotCache` for tests and lifecycle management. Mount the new route after `/api` authentication.

- [ ] **Step 4: Add failing mutation-invalidation tests**

For successful instance actions, create/delete, snapshot create/delete/restore/schedule, and resource create/update/delete, inject a spy and assert it receives the affected `serverId` once. Assert failed upstream mutations do not invalidate.

- [ ] **Step 5: Implement invalidation after successful writes**

Call `invalidateDashboard(req.params.serverId)` only after the Incus mutation and related persistence succeed. Do not invalidate read routes or validation failures.

- [ ] **Step 6: Run API and affected route tests and confirm GREEN**

Run: `node --test test/dashboard-snapshot-api.test.js test/instances-api.test.js test/snapshots-api.test.js test/resource-mgmt-api.test.js`

Expected: all tests pass and timing headers contain no infrastructure identifiers.

- [ ] **Step 7: Commit Task 3**

```bash
git add routes/dashboardSnapshot.js server.js routes/instances.js routes/snapshots.js routes/resourceMgmt.js test/dashboard-snapshot-api.test.js test/instances-api.test.js test/snapshots-api.test.js test/resource-mgmt-api.test.js
git commit -m "feat: serve cached dashboard snapshots"
```

### Task 4: Visibility-aware, non-overlapping browser polling

**Files:**
- Create: `public/dashboardPoller.js`
- Create: `test/dashboard-poller.test.js`
- Modify: `public/app.js`
- Modify: relevant UI/static tests under `test/`

**Interfaces:**
- Produces: `createDashboardPoller({ refresh, shouldPoll, isHidden, schedule, cancel, now, successMs = 10000, maxBackoffMs = 60000 })`.
- Poller methods: `start()`, `stop()`, `poke()`, `state()`.
- `refresh({ force, signal })` resolves with the snapshot generation timestamp.

- [ ] **Step 1: Write failing poller state-machine tests**

Use injected fake timers rather than real sleeps. Assert no overlapping refresh, pause while hidden, pause when `shouldPoll()` is false, immediate stale refresh on `poke()`, backoff sequence 10/20/40/60 seconds, success reset, and abort/ignore behavior after `stop()`.

- [ ] **Step 2: Run poller tests and confirm RED**

Run: `node --test test/dashboard-poller.test.js`

Expected: FAIL because `public/dashboardPoller.js` does not exist.

- [ ] **Step 3: Implement the polling controller**

Use one timer handle, one `AbortController`, an `inFlight` promise, `failureCount`, and `lastSuccessAt`. Schedule only in `finally`. `poke()` cancels the pending timer and runs immediately only when polling is allowed and no refresh is active.

- [ ] **Step 4: Replace dashboard fan-out with snapshot application**

Import the poller from `/dashboardPoller.js`. Add `loadDashboardSnapshot({ force = false, signal } = {})` to fetch `/api/servers/${currentServer}/dashboard-snapshot${force ? '?refresh=1' : ''}`. Capture the requested server ID before awaiting; discard the response if `currentServer` changed. Apply instances, health, resource counts, confidence maps, recovery rows, and `generatedAt`, then call one render coordinator.

- [ ] **Step 5: Wire view and visibility lifecycle**

Start after login, stop on logout, call `poke()` on `visibilitychange`, server selection, and return to dashboard/workload mode. `shouldPoll()` must inspect the current workspace classes and return false for Fleet, Cluster, Recovery, Jarvis, and center modes. Keep alert refresh independent.

- [ ] **Step 6: Run poller and UI tests and confirm GREEN**

Run: `node --test test/dashboard-poller.test.js test/workload-refresh.test.js test/static.test.js test/operational-confidence-ui.test.js test/recovery-center-workspace.test.js`

Expected: all tests pass; static tests confirm `dashboardPoller.js` is served and the old `setInterval(refreshDashboard, 10000)` is absent.

- [ ] **Step 7: Commit Task 4**

```bash
git add public/dashboardPoller.js public/app.js public/index.html test/dashboard-poller.test.js test/workload-refresh.test.js test/static.test.js test/operational-confidence-ui.test.js test/recovery-center-workspace.test.js
git commit -m "feat: make dashboard polling visibility aware"
```

### Task 5: Ordinary Incus request deadlines

**Files:**
- Modify: `lib/incusTransport.js`
- Modify: `test/incusTransport.test.js`

**Interfaces:**
- Extend `createHttpsTransport({ apiUrl, fingerprint, clientCert, clientKey, headerTimeoutMs = 8000, totalTimeoutMs = 30000 })`.
- Timeout failures reject with `{ statusCode: 502, expose: true }` and a stable message identifying an upstream timeout without exposing the server address.

- [ ] **Step 1: Write failing timeout tests**

Inject or fake `https.request` using the existing test seam. Cover no response headers, response body that never ends, successful cleanup, and verify `openPinnedStream` retains its 600000 ms timeout.

- [ ] **Step 2: Run transport tests and confirm RED**

Run: `node --test test/incusTransport.test.js`

Expected: timeout cases fail because ordinary requests do not currently install timers.

- [ ] **Step 3: Implement header and total deadlines**

Start independent absolute header and total timers before `https.request`. Clear the header timer in the response callback, leave the total timer active until the body ends, and destroy the request on either deadline. Centralize settle/cleanup so only the first resolve or rejection wins and every timer is cleared.

- [ ] **Step 4: Run transport tests and confirm GREEN**

Run: `node --test test/incusTransport.test.js test/incusClient.test.js`

Expected: all tests pass and certificate mismatch behavior remains unchanged.

- [ ] **Step 5: Commit Task 5**

```bash
git add lib/incusTransport.js test/incusTransport.test.js
git commit -m "fix: bound ordinary Incus requests"
```

### Task 6: Full verification and operational measurement

**Files:**
- Modify: `README.md` or `deploy/DEPLOYMENT.md` only if a new timeout or polling environment setting is exposed.
- Modify: `CHANGELOG.md` with the user-visible responsiveness summary.

**Interfaces:**
- No new runtime interface; this task validates the completed phase.

- [ ] **Step 1: Add the changelog entry**

Document that dashboard data is now coalesced into one cached snapshot, hidden/non-dashboard views stop polling, refreshes cannot overlap, and stalled Incus requests terminate safely.

- [ ] **Step 2: Run the full automated verification**

Run:

```bash
npm ci
npm test
npm run lint
node --check server.js
node --check public/app.js
docker build -t incus-control:responsive-dashboard-test .
git diff --check origin/main...HEAD
```

Expected: every command exits zero, the complete Node test summary reports zero failures, ESLint reports zero errors, and the Docker image builds successfully.

- [ ] **Step 3: Perform a production-like request-count check**

Start the application with a fake or test Incus client instrumented with call counters. Load the dashboard twice inside ten seconds and assert the second request is a cache hit with no additional Incus calls. Allow the TTL to expire and assert exactly one new generation. Record the observed endpoint duration and `Server-Timing` header in the commit message or handoff notes; do not commit environment-specific measurements.

- [ ] **Step 4: Review the final diff against the spec**

Confirm each success criterion in the design: one browser snapshot request, one snapshot read per workload per generation, no overlapping/hidden polling, bounded ordinary transport requests, unchanged confidence results, and compatible specialist endpoints.

- [ ] **Step 5: Commit Task 6**

```bash
git add CHANGELOG.md README.md deploy/DEPLOYMENT.md
git commit -m "docs: document responsive dashboard pipeline"
```

Only include `README.md` or `deploy/DEPLOYMENT.md` in this commit if Task 5 introduced operator-configurable environment settings; otherwise commit `CHANGELOG.md` alone.
