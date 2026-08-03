# Incus Control — Update Awareness, Phase 1 (Incus daemon version) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Phase 1 of the Update Awareness epic — Incus daemon version awareness across servers/cluster members, with a new background scanner, a new `updates.json` store, two new alert rules, and a new "Updates" center in the UI. Phases 2 (image freshness) and 3 (guest OS package updates) build on this same scaffolding in follow-up plans.

**Architecture:** A third in-pod background worker (`updateScanner`, mirroring `alertEvaluator`/`backupScheduler`) ticks daily: fetches the latest upstream Incus release (injectable, real impl hits GitHub's API), reads each server's (and cluster member's) `server_version`, and writes outdated/mismatched flags to a new `data/updates.json` store. The existing `alertEvaluator`'s per-tick `gather` reads that cache (not a live re-fetch) to feed two new alert rules. A new `GET /api/updates` route (any authenticated role — no secrets) feeds a new "Updates" center in the UI, styled like the existing Audit center (cross-server, no `currentServer` selection required).

**Tech Stack:** Node 22 (global `fetch` available), Express, `node --test`, existing project conventions throughout.

## Global Constraints

- Full spec: `docs/superpowers/specs/2026-08-03-incus-control-update-awareness-design.md` — read it once before starting; this plan implements only its Phase 1 section.
- Follow existing patterns exactly: `lib/alertStore.js` (persistence), `lib/alertEvaluator.js` (worker tick/start/stop), `routes/alerts.js` (routes), `test/alert-evaluator.test.js` / `test/alert-store.test.js` (test style).
- No real network calls in tests — `fetchLatestIncusVersion` must be injectable via `createApp({ ..., fetchLatestIncusVersion })`, exactly like `postWebhook`/`makeUploader` already are (`server.js:50`).
- The worker is constructed in `createApp` but `.start()`ed only in the runtime block (`server.js` bottom, alongside `app.locals.backupScheduler.start()` / `app.locals.alertEvaluator.start()`) — never under test.
- `GET /api/updates` has no role gate beyond the global `app.use('/api', requireAuth)` (`server.js:194`) — matches `GET /api/alerts`. Nav button for the Updates center is **not** `admin-only` (unlike Audit).
- Deploy pattern once all tasks pass: `podman build -t 192.168.1.156:5000/incus-control:vNN incus-control/`, push, merge to main (ff-only), bump `k8s/incus-control/deployment.yaml`, push, ArgoCD hard-refresh, confirm pod on `:vNN`.

---

### Task 1: `lib/updateCheck.js` — pure version-compare logic + real GitHub fetch

**Files:**
- Create: `incus-control/lib/updateCheck.js`
- Test: `incus-control/test/update-check.test.js`

**Interfaces:**
- Produces: `compareVersions(a, b) -> -1|0|1`, `isOutdated(current, latest) -> boolean`, `hasVersionMismatch(memberVersions: Record<string,string>) -> boolean`, `async fetchLatestIncusVersion() -> { version: string, checkedAt: string } | null` (real implementation using global `fetch` against `https://api.github.com/repos/lxc/incus/releases/latest`, parsing `tag_name` and stripping a leading `v`; returns `null` on any fetch/parse failure — callers must treat `null` as "couldn't determine, keep prior cached value").
- Consumes: nothing (no I/O in the compare functions).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/update-check.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, isOutdated, hasVersionMismatch } from '../lib/updateCheck.js';

test('compareVersions orders MAJOR.MINOR[.PATCH] strings numerically, not lexically', () => {
  assert.equal(compareVersions('6.9', '6.10'), -1); // lexical would say 6.9 > 6.10 — must not
  assert.equal(compareVersions('6.10', '6.9'), 1);
  assert.equal(compareVersions('6.3', '6.3'), 0);
  assert.equal(compareVersions('6.3.1', '6.3'), 1);
  assert.equal(compareVersions('5.21', '6.0'), -1);
});

test('isOutdated is true only when current is strictly behind latest', () => {
  assert.equal(isOutdated('6.3', '6.5'), true);
  assert.equal(isOutdated('6.5', '6.5'), false);
  assert.equal(isOutdated('6.6', '6.5'), false);
  assert.equal(isOutdated('', '6.5'), false); // unknown current -> can't claim outdated
  assert.equal(isOutdated('6.3', ''), false); // unknown latest -> can't claim outdated
});

test('hasVersionMismatch is true only when members disagree', () => {
  assert.equal(hasVersionMismatch({ a: '6.3', b: '6.3' }), false);
  assert.equal(hasVersionMismatch({ a: '6.3', b: '6.2' }), true);
  assert.equal(hasVersionMismatch({ a: '6.3' }), false); // single member can't mismatch
  assert.equal(hasVersionMismatch({}), false);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/update-check.test.js`
Expected: FAIL — `../lib/updateCheck.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/updateCheck.js
// Pure version-compare logic (no I/O), plus the one real network call this
// phase needs. compareVersions/isOutdated/hasVersionMismatch never throw and
// never do I/O — fetchLatestIncusVersion is the sole exception, and it
// swallows its own errors (returns null) so a GitHub outage never breaks a
// scan tick.

function parts(v) {
  return String(v || '').split('.').map((n) => Number(n) || 0);
}

export function compareVersions(a, b) {
  const pa = parts(a), pb = parts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0, db = pb[i] || 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

export function isOutdated(current, latest) {
  if (!current || !latest) return false;
  return compareVersions(current, latest) < 0;
}

export function hasVersionMismatch(memberVersions) {
  const versions = new Set(Object.values(memberVersions || {}).filter(Boolean));
  return versions.size > 1;
}

export async function fetchLatestIncusVersion() {
  try {
    const res = await fetch('https://api.github.com/repos/lxc/incus/releases/latest', {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'incus-control' },
    });
    if (!res.ok) return null;
    const json = await res.json();
    const tag = String(json.tag_name || '').replace(/^v/, '');
    if (!tag) return null;
    return { version: tag, checkedAt: new Date().toISOString() };
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/update-check.test.js`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/updateCheck.js incus-control/test/update-check.test.js
git commit -m "feat(incus-control): version-compare logic + latest-Incus-release fetch"
```

---

### Task 2: `lib/incusClient.js` — per-member `serverInfo(target)`

**Files:**
- Modify: `incus-control/lib/incusClient.js:5` (the `serverInfo` line inside the returned client object)
- Test: `incus-control/test/incusClient.test.js`

**Interfaces:**
- Consumes: the existing `call(method, path)` closure already defined in `createIncusClient` (`incus-control/lib/incusClient.js`), and the existing `const enc = encodeURIComponent;` at `incus-control/lib/incusClient.js:42` (already in scope where `serverInfo` is defined).
- Produces: `client.serverInfo(target?: string)` — when `target` is given, calls `GET /1.0?target=<target>` (URL-encoded); otherwise unchanged (`GET /1.0`). Existing no-arg callers (`serverInfo()`) are unaffected.

- [ ] **Step 1: Write the failing test**

Append to `incus-control/test/incusClient.test.js` (follow the existing `fakeTransport` helper already defined at the top of that file):

```js
test('serverInfo(target) queries a specific cluster member', async () => {
  const { request, calls } = fakeTransport({
    'GET /1.0?target=node2': { statusCode: 200, json: { type: 'sync', metadata: { environment: { server_version: '6.3' } } } },
  });
  const client = createIncusClient({ request });
  const info = await client.serverInfo('node2');
  assert.equal(info.environment.server_version, '6.3');
  assert.equal(calls[0].path, '/1.0?target=node2');
});

test('serverInfo() with no target is unchanged', async () => {
  const { request, calls } = fakeTransport({
    'GET /1.0': { statusCode: 200, json: { type: 'sync', metadata: { environment: { server_version: '6.3' } } } },
  });
  const client = createIncusClient({ request });
  await client.serverInfo();
  assert.equal(calls[0].path, '/1.0');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: FAIL on the first new test (`GET /1.0?target=node2` not a registered route — current `serverInfo` always calls `GET /1.0`).

- [ ] **Step 3: Implement**

In `incus-control/lib/incusClient.js`, change line 5 from:

```js
    serverInfo: () => call('GET', '/1.0'),
```

to:

```js
    serverInfo: (target) => call('GET', target ? `/1.0?target=${enc(target)}` : '/1.0'),
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/incusClient.test.js`
Expected: PASS (all tests in the file, including the 2 new ones)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/incusClient.js incus-control/test/incusClient.test.js
git commit -m "feat(incus-control): serverInfo(target) for per-cluster-member queries"
```

---

### Task 3: `lib/updatesStore.js` — persistence

**Files:**
- Create: `incus-control/lib/updatesStore.js`
- Test: `incus-control/test/updates-store.test.js`

**Interfaces:**
- Consumes: nothing beyond `node:fs/promises` and `node:path` (mirror `incus-control/lib/alertStore.js` exactly for the read/write/mkdir/rename pattern).
- Produces: `createUpdatesStore(path) -> { async snapshot(), async saveDaemonScan(perServerResults), async saveLatestVersion(versionInfo) }`.
  - `snapshot()` returns the full on-disk shape: `{ latestIncusVersion: {version,checkedAt}|null, daemon: Record<serverId, {checkedAt,version,members,outdated,mismatched}> }` (Phase 2/3 will add `images`/`guestUpdates` siblings later — do not pre-create empty keys for those in this task).
  - `saveDaemonScan(perServerResults: Record<serverId, {...}>)` replaces the entire `daemon` map with the given object (the scanner always computes a full pass every tick, so this is a full replace, not a per-key merge).
  - `saveLatestVersion(versionInfo)` sets `latestIncusVersion` only when `versionInfo` is non-null (a failed GitHub fetch must not clobber the last-known-good cached version — see Global Constraints).

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/updates-store.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUpdatesStore } from '../lib/updatesStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'updates-'));
  return createUpdatesStore(join(dir, 'updates.json'));
}

test('snapshot on a fresh store is empty but well-shaped', async () => {
  const s = await store();
  const snap = await s.snapshot();
  assert.deepEqual(snap, { latestIncusVersion: null, daemon: {} });
});

test('saveDaemonScan replaces the whole daemon map', async () => {
  const s = await store();
  await s.saveDaemonScan({ srv1: { checkedAt: 't1', version: '6.3', members: {}, outdated: true, mismatched: false } });
  assert.deepEqual((await s.snapshot()).daemon, { srv1: { checkedAt: 't1', version: '6.3', members: {}, outdated: true, mismatched: false } });
  await s.saveDaemonScan({ srv2: { checkedAt: 't2', version: '6.5', members: {}, outdated: false, mismatched: false } });
  assert.deepEqual(Object.keys((await s.snapshot()).daemon), ['srv2']); // srv1 is gone — full replace, not merge
});

test('saveLatestVersion sets the cache; a null value is ignored (keeps last-known-good)', async () => {
  const s = await store();
  await s.saveLatestVersion({ version: '6.5', checkedAt: 't1' });
  assert.deepEqual((await s.snapshot()).latestIncusVersion, { version: '6.5', checkedAt: 't1' });
  await s.saveLatestVersion(null); // e.g. GitHub was unreachable this tick
  assert.deepEqual((await s.snapshot()).latestIncusVersion, { version: '6.5', checkedAt: 't1' }); // unchanged
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/updates-store.test.js`
Expected: FAIL — `../lib/updatesStore.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/updatesStore.js
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';

export function createUpdatesStore(path) {
  let queue = Promise.resolve();

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { latestIncusVersion: null, daemon: {} }; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  function mutate(fn) {
    const run = queue.then(async () => { const data = await read(); await fn(data); await write(data); });
    queue = run.catch(() => {});
    return run;
  }

  return {
    async snapshot() { return read(); },
    async saveDaemonScan(perServerResults) { return mutate((data) => { data.daemon = perServerResults || {}; }); },
    async saveLatestVersion(versionInfo) { if (!versionInfo) return; return mutate((data) => { data.latestIncusVersion = versionInfo; }); },
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/updates-store.test.js`
Expected: PASS (3 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/updatesStore.js incus-control/test/updates-store.test.js
git commit -m "feat(incus-control): updates.json store for the update-awareness scanner"
```

---

### Task 4: `lib/updateScanner.js` — the daily background worker

**Files:**
- Create: `incus-control/lib/updateScanner.js`
- Test: `incus-control/test/update-scanner.test.js`

**Interfaces:**
- Consumes: `compareVersions`/`isOutdated`/`hasVersionMismatch` from Task 1 (`incus-control/lib/updateCheck.js`), `client.serverInfo(target?)` from Task 2, `client.getCluster()` and `client.listClusterMembers()` (both already exist in `incus-control/lib/incusClient.js`), `updatesStore.saveDaemonScan`/`saveLatestVersion` from Task 3.
- Produces: `createUpdateScanner({ listServers, clientFactory, updatesStore, fetchLatestVersion, clock = () => Date.now(), intervalMs = 86400000 }) -> { tick, start, stop }` — same shape as `createAlertEvaluator` (`incus-control/lib/alertEvaluator.js`): `tick()` runs one pass and is directly callable in tests without timers; `start()` calls `tick()` immediately then sets an unref'd interval; `stop()` clears it.
- Per server in one tick: build a `client = await clientFactory(server)`, call `client.serverInfo()` for the server's own version; call `client.getCluster()`, and if `.enabled`, call `client.listClusterMembers()` then `client.serverInfo(member.server_name)` for each member to build a `members: {name: version}` map. Compute `outdated = isOutdated(version, latestVersion)` and `mismatched = hasVersionMismatch(members)`. A server that throws (unreachable) is recorded with `version: '', members: {}, outdated: false, mismatched: false` — the existing `server-unreachable` alert rule already covers reachability; this scanner must not also fail loudly for it.

- [ ] **Step 1: Write the failing tests**

```js
// incus-control/test/update-scanner.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUpdatesStore } from '../lib/updatesStore.js';
import { createUpdateScanner } from '../lib/updateScanner.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'updscan-'));
  return createUpdatesStore(join(dir, 'updates.json'));
}

test('tick records a standalone server\'s version and outdated flag', async () => {
  const updatesStore = await store();
  const client = { serverInfo: async () => ({ environment: { server_version: '6.3' } }), getCluster: async () => ({ enabled: false }) };
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.equal(snap.latestIncusVersion.version, '6.5');
  assert.equal(snap.daemon.s1.version, '6.3');
  assert.equal(snap.daemon.s1.outdated, true);
  assert.equal(snap.daemon.s1.mismatched, false);
  assert.deepEqual(snap.daemon.s1.members, {});
});

test('tick records per-member versions and flags a mismatch on a clustered server', async () => {
  const updatesStore = await store();
  const client = {
    serverInfo: async (target) => ({ environment: { server_version: target === 'b' ? '6.2' : '6.3' } }),
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'a' }, { server_name: 'b' }],
  };
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.3', checkedAt: 't1' }),
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.deepEqual(snap.daemon.s1.members, { a: '6.3', b: '6.2' });
  assert.equal(snap.daemon.s1.mismatched, true);
});

test('an unreachable server is recorded without throwing and without blocking other servers', async () => {
  const updatesStore = await store();
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 'bad', name: 'down' }, { id: 'ok', name: 'up' }],
    clientFactory: async (server) => {
      if (server.id === 'bad') throw new Error('unreachable');
      return { serverInfo: async () => ({ environment: { server_version: '6.5' } }), getCluster: async () => ({ enabled: false }) };
    },
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.equal(snap.daemon.bad.version, '');
  assert.equal(snap.daemon.bad.outdated, false);
  assert.equal(snap.daemon.ok.version, '6.5');
});

test('a failed GitHub fetch keeps the prior cached latest version', async () => {
  const updatesStore = await store();
  await updatesStore.saveLatestVersion({ version: '6.5', checkedAt: 't0' });
  const scanner = createUpdateScanner({
    listServers: async () => [],
    clientFactory: async () => ({}),
    updatesStore,
    fetchLatestVersion: async () => null, // simulated outage
  });
  await scanner.tick();
  assert.equal((await updatesStore.snapshot()).latestIncusVersion.version, '6.5');
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/update-scanner.test.js`
Expected: FAIL — `../lib/updateScanner.js` does not exist yet.

- [ ] **Step 3: Implement**

```js
// incus-control/lib/updateScanner.js
import { isOutdated, hasVersionMismatch } from './updateCheck.js';

export function createUpdateScanner({ listServers, clientFactory, updatesStore, fetchLatestVersion, clock = () => Date.now(), intervalMs = 86400000 }) {
  let timer = null;
  let ticking = false;

  async function scanOneServer(server, latestVersion, nowIso) {
    try {
      const client = await clientFactory(server);
      const info = await client.serverInfo();
      const version = (info && info.environment && info.environment.server_version) || '';
      const members = {};
      const cluster = await client.getCluster().catch(() => ({ enabled: false }));
      if (cluster && cluster.enabled) {
        const raw = await client.listClusterMembers().catch(() => []);
        for (const m of (Array.isArray(raw) ? raw : [])) {
          const name = m.server_name || m.name;
          if (!name) continue;
          const memberInfo = await client.serverInfo(name).catch(() => null);
          members[name] = (memberInfo && memberInfo.environment && memberInfo.environment.server_version) || '';
        }
      }
      return { checkedAt: nowIso, version, members, outdated: isOutdated(version, latestVersion), mismatched: hasVersionMismatch(members) };
    } catch {
      return { checkedAt: nowIso, version: '', members: {}, outdated: false, mismatched: false };
    }
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const nowIso = new Date(clock()).toISOString();
      const latestInfo = await fetchLatestVersion();
      await updatesStore.saveLatestVersion(latestInfo);
      const latestVersion = latestInfo ? latestInfo.version : ((await updatesStore.snapshot()).latestIncusVersion || {}).version || '';
      const perServer = {};
      for (const server of await listServers()) {
        perServer[server.id] = await scanOneServer(server, latestVersion, nowIso);
      }
      await updatesStore.saveDaemonScan(perServer);
    } finally { ticking = false; }
  }

  return {
    tick,
    start() { if (timer) return; timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); if (timer.unref) timer.unref(); tick().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/update-scanner.test.js`
Expected: PASS (4 tests)

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/updateScanner.js incus-control/test/update-scanner.test.js
git commit -m "feat(incus-control): daily update-scanner worker for daemon version checks"
```

---

### Task 5: Wire daemon-version signals into 2 new alert rules

**Files:**
- Modify: `incus-control/lib/alertRules.js` (add 2 `DEFAULT_RULES` entries + 2 checks in `evaluateServer`)
- Modify: `incus-control/lib/alertSignals.js` (`gatherSignals` gains an optional 3rd param)
- Test: `incus-control/test/alert-rules.test.js` (append), `incus-control/test/alert-evaluator.test.js` (no new test required — Task 6 wires the real cache lookup in `server.js`, which isn't unit-tested there; this task's own tests cover the rule logic and the signals-merge helper)

**Interfaces:**
- Consumes: `signals.daemonOutdated: boolean`, `signals.daemonMismatched: boolean` (new optional fields on the existing `signals` object already produced by `gatherSignals`).
- Produces: two new alert keys following the existing `mk(serverId, rule, subject, severity, title, message)` helper already in `incus-control/lib/alertRules.js` — `rule: 'incus-outdated'` and `rule: 'incus-version-mismatch'`, both `subject: ''` (server-level, not per-resource, matching how `server-unreachable` uses `subject: ''`).

- [ ] **Step 1: Write the failing tests**

Append to `incus-control/test/alert-rules.test.js` (match the existing file's style — read it first to match exact import/helper names in use):

```js
test('incus-outdated fires when signals.daemonOutdated is true', () => {
  const signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], members: [], instances: [], daemonOutdated: true, daemonMismatched: false };
  const { firing } = evaluateServer(signals, {}, []);
  assert.ok(firing.some((f) => f.rule === 'incus-outdated'));
});

test('incus-version-mismatch fires when signals.daemonMismatched is true', () => {
  const signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], members: [], instances: [], daemonOutdated: false, daemonMismatched: true };
  const { firing } = evaluateServer(signals, {}, []);
  assert.ok(firing.some((f) => f.rule === 'incus-version-mismatch'));
});

test('neither fires when both flags are false or absent', () => {
  const signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], members: [], instances: [] };
  const { firing } = evaluateServer(signals, {}, []);
  assert.equal(firing.some((f) => f.rule === 'incus-outdated' || f.rule === 'incus-version-mismatch'), false);
});

test('both rules can be disabled via config.rules', () => {
  const signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], members: [], instances: [], daemonOutdated: true, daemonMismatched: true };
  const config = { rules: { incusOutdated: { enabled: false }, incusVersionMismatch: { enabled: false } } };
  const { firing } = evaluateServer(signals, config, []);
  assert.equal(firing.some((f) => f.rule === 'incus-outdated' || f.rule === 'incus-version-mismatch'), false);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/alert-rules.test.js`
Expected: FAIL — no `incus-outdated`/`incus-version-mismatch` rule exists yet.

- [ ] **Step 3: Implement**

In `incus-control/lib/alertRules.js`, add two entries to `DEFAULT_RULES`:

```js
export const DEFAULT_RULES = {
  serverUnreachable: { enabled: true },
  storagePressure: { enabled: true, thresholdPct: 85 },
  memberDown: { enabled: true },
  instanceDown: { enabled: true },
  backupFailed: { enabled: true },
  incusOutdated: { enabled: true },
  incusVersionMismatch: { enabled: true },
};
```

And inside `evaluateServer`, after the existing `memberDown` block and before the `for (const i of signals.instances || [])` loop, add:

```js
  if (rules.incusOutdated.enabled && signals.daemonOutdated) {
    firing.push(mk(serverId, 'incus-outdated', '', 'warning', `${name} is running an outdated Incus version`, `${name} is behind the latest available Incus release.`));
  }
  if (rules.incusVersionMismatch.enabled && signals.daemonMismatched) {
    firing.push(mk(serverId, 'incus-version-mismatch', '', 'warning', `${name} has mismatched Incus versions across members`, `Cluster members on ${name} are not all running the same Incus version.`));
  }
```

In `incus-control/lib/alertSignals.js`, change the `gatherSignals` signature to accept an optional 3rd argument and merge it in:

```js
export async function gatherSignals(client, server, daemonSnapshot) {
  const instances = await client.listInstances();
  const signals = { serverId: server.id, serverName: server.name, reachable: true, pools: [], members: [], instances: (Array.isArray(instances) ? instances : []).map((i) => ({ name: i.name, status: i.status })) };
  const pools = await client.listStoragePools().catch(() => []);
  signals.pools = await Promise.all((Array.isArray(pools) ? pools : []).map(async (p) => { const r = await client.storagePoolResources(p.name).catch(() => ({})); const s = (r && r.space) || {}; return { name: p.name, used: s.used || 0, total: s.total || 0 }; }));
  const cluster = await client.getCluster().catch(() => ({ enabled: false }));
  if (cluster && cluster.enabled) {
    const raw = await client.listClusterMembers().catch(() => []);
    signals.members = (Array.isArray(raw) ? raw : []).map((m) => ({ name: m.server_name || m.name, status: m.status }));
  }
  if (daemonSnapshot) {
    signals.daemonOutdated = !!daemonSnapshot.outdated;
    signals.daemonMismatched = !!daemonSnapshot.mismatched;
  }
  return signals;
}
```

(The 3rd argument is optional and additive — every existing caller of `gatherSignals(client, server)` keeps working unchanged; only `server.js`'s `alertEvaluator` construction, updated in Task 6, will pass it.)

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/alert-rules.test.js`
Expected: PASS (all tests in the file, including the 4 new ones)

Also run the full suite to confirm nothing that depends on `gatherSignals`'s old 2-arg shape broke: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/alertRules.js incus-control/lib/alertSignals.js incus-control/test/alert-rules.test.js
git commit -m "feat(incus-control): incus-outdated and incus-version-mismatch alert rules"
```

---

### Task 6: `routes/updates.js` + `server.js` wiring (store, scanner, alertEvaluator hookup, route registration, runtime start)

**Files:**
- Create: `incus-control/routes/updates.js`
- Modify: `incus-control/server.js` (imports; `createApp` signature; store/scanner construction; `alertEvaluator`'s `gather` callback; route registration; runtime `.start()` block)
- Modify: `incus-control/test/_agent.js` (`makeApp` gains an auto-generated `updatesDataPath`, same pattern as the existing `alertDataPath`)
- Test: `incus-control/test/updates-api.test.js`

**Interfaces:**
- Consumes: `createUpdatesStore` (Task 3), `createUpdateScanner` (Task 4), `fetchLatestIncusVersion` (Task 1), `gatherSignals` (Task 5's updated signature), the existing `resolvedClientFactory`, `serverStore`, `alertStore`, `backupStore`, `alertPost` already present in `server.js`.
- Produces: `GET /api/updates -> updatesStore.snapshot()` (no role gate beyond global auth, matching `GET /api/alerts` in `incus-control/routes/alerts.js`). `createApp({ ..., updatesDataPath, fetchLatestIncusVersion })` — both injectable, mirroring the existing `alertDataPath`/`postWebhook` pattern at `server.js:50`.

**Note on `_agent.js`:** its `makeApp` does **not** spread arbitrary options through to `createApp` — `alertDataPath` there is an auto-generated tmpdir path (`join(dir, 'alerts.json')`), not a caller-supplied parameter; `makeApp`'s destructured options list (`users, clientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, postWebhook`) doesn't include it. So this task adds `updatesDataPath` to `_agent.js` the same way — an auto-generated `join(dir, 'updates.json')` local, not a new caller-facing parameter — so every test gets an isolated updates store automatically, matching how alerts/backups/operations already work.

- [ ] **Step 1: Write the failing test**

```js
// incus-control/test/updates-api.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /api/updates is readable by any authenticated role (no secrets in this payload)', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const admin = await loggedInAgent(app);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const a = await admin.get('/api/updates');
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, { latestIncusVersion: null, daemon: {} });
  const v = await viewer.get('/api/updates');
  assert.equal(v.status, 200);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/updates-api.test.js`
Expected: FAIL — `GET /api/updates` is a 404 (route doesn't exist yet; `_agent.js` doesn't wire `updatesDataPath` into `createApp` yet either).

- [ ] **Step 3: Implement**

Create `incus-control/routes/updates.js`:

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

export function updateRoutes({ getUpdatesStore }) {
  const router = Router();
  router.get('/api/updates', asyncHandler(async (_req, res) => {
    res.json(await getUpdatesStore().snapshot());
  }));
  return router;
}
```

In `incus-control/server.js`:

1. Add imports near the existing alert imports (`server.js:39-41`):

```js
import { updateRoutes } from './routes/updates.js';
import { createUpdatesStore } from './lib/updatesStore.js';
import { createUpdateScanner } from './lib/updateScanner.js';
import { fetchLatestIncusVersion as realFetchLatestIncusVersion } from './lib/updateCheck.js';
```

2. Extend the `createApp` destructured signature (`server.js:50`) to add `updatesDataPath, fetchLatestIncusVersion = realFetchLatestIncusVersion`:

```js
export function createApp({ configPath, usersPath, serversPath, recoveryMetadataPath, operationalDataPath, backupDataPath, alertDataPath, updatesDataPath, backupSecret = process.env.BACKUP_SECRET || '', clientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, makeUploader = realMakeUploader, postWebhook = realPostWebhook, fetchLatestIncusVersion = realFetchLatestIncusVersion } = {}) {
```

3. Right after the existing `alertEvaluator` construction block (`server.js:125-136`), construct the store and scanner:

```js
  const updatesStore = createUpdatesStore(updatesDataPath || join(__dirname, 'data', 'updates.json'));
  app.locals.updatesStore = updatesStore;
  const updateScanner = createUpdateScanner({
    listServers: () => serverStore.list(),
    clientFactory: resolvedClientFactory,
    updatesStore,
    fetchLatestVersion: fetchLatestIncusVersion,
  });
  app.locals.updateScanner = updateScanner;
```

4. Change the existing `alertEvaluator`'s `gather` callback (`server.js:133`) from:

```js
    gather: async (server) => { try { const c = await resolvedClientFactory(server); return await gatherSignals(c, server); } catch { return { serverId: server.id, serverName: server.name, reachable: false }; } },
```

to:

```js
    gather: async (server) => {
      try {
        const c = await resolvedClientFactory(server);
        const daemon = (await updatesStore.snapshot()).daemon[server.id];
        return await gatherSignals(c, server, daemon);
      } catch { return { serverId: server.id, serverName: server.name, reachable: false }; }
    },
```

5. Register the route alongside the other route registrations (`server.js:202`, right after `app.use(alertRoutes(...))`):

```js
  app.use(updateRoutes({ getUpdatesStore: () => updatesStore }));
```

6. In the runtime-only block at the bottom of `server.js` (next to `server.js:255-256`), add:

```js
  app.locals.updateScanner.start();
```

7. In `incus-control/test/_agent.js`, add an auto-generated `updatesDataPath` local next to the existing `alertDataPath` local, and pass it into `createApp(...)`:

```js
  const alertDataPath = join(dir, 'alerts.json');
  const updatesDataPath = join(dir, 'updates.json');
```

and add `updatesDataPath` to the `createApp({ ... })` call's argument object (alongside the existing `alertDataPath`).

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --test test/updates-api.test.js`
Expected: PASS

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail (this confirms the `alertEvaluator` gather-signature change and the `createApp` signature extension didn't regress anything).

- [ ] **Step 5: Commit**

```bash
git add incus-control/routes/updates.js incus-control/server.js incus-control/test/_agent.js incus-control/test/updates-api.test.js
git commit -m "feat(incus-control): GET /api/updates route + wire updateScanner into server.js"
```

---

### Task 7: Updates center UI (nav + center dispatch + renderer)

**Files:**
- Modify: `incus-control/public/index.html` (nav button)
- Modify: `incus-control/public/app.js` (`centerMeta`, `openCenter`'s no-server exemption + dispatch, new `loadUpdatesCenter`, nav click wiring)
- Test: `incus-control/test/updates-ui.test.js`

**Interfaces:**
- Consumes: `GET /api/updates` (Task 6), the existing `openCenter(kind)` / `centerMeta` / `setActiveNav` / `escapeHtml` / `centerMetric` helpers already in `incus-control/public/app.js`.
- Produces: a nav button `#nav-updates`, a `centerMeta.updates` entry, an `openCenter('updates')` path that (like `'audit'`) does **not** require `currentServer` to be selected, and `loadUpdatesCenter()` rendering the daemon-version summary + per-server table into `#center-overview`/`#center-resources` (following the `loadAuditCenter` structural pattern — read `incus-control/public/app.js` around `loadAuditCenter` before writing this, to match its exact `$('#center-...')` targeting).

- [ ] **Step 1: Write the failing test**

```js
// incus-control/test/updates-ui.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('Updates nav button exists and is not admin-only (GET /api/updates has no role gate)', () => {
  assert.match(html, /id="nav-updates"/);
  const navLine = html.split('\n').find((l) => l.includes('id="nav-updates"'));
  assert.doesNotMatch(navLine, /admin-only/);
});

test('Updates center is registered and reachable without selecting a server first, like Audit', () => {
  assert.match(js, /updates: \{ title:/);
  assert.match(js, /kind !== 'audit' && kind !== 'updates'/);
  assert.match(js, /async function loadUpdatesCenter/);
  assert.match(js, /await loadUpdatesCenter\(\)/);
  assert.match(js, /\/api\/updates/);
});

test('Updates nav is wired to openCenter', () => {
  assert.match(js, /nav-updates.*openCenter\('updates'\)/);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `cd incus-control && node --test test/updates-ui.test.js`
Expected: FAIL — none of these markers exist yet.

- [ ] **Step 3: Implement**

In `incus-control/public/index.html`, add a nav button near `#nav-audit` (`incus-control/public/index.html:95`) — **not** `admin-only`:

```html
<button id="nav-updates" class="nav-item" type="button" title="Updates"><span>⇪</span>Updates</button>
```

In `incus-control/public/app.js`:

1. Add to `centerMeta` (`incus-control/public/app.js:2851`), alongside the `audit` entry:

```js
  updates: { title: 'Updates Center', eyebrow: 'Fleet workspace', description: 'Track Incus daemon versions and cluster-member consistency across every server.' },
```

2. In `openCenter` (`incus-control/public/app.js:3101`), extend the no-server exemption from:

```js
  if (kind !== 'audit' && !currentServer) { alert('Select a server first.'); return; }
```

to:

```js
  if (kind !== 'audit' && kind !== 'updates' && !currentServer) { alert('Select a server first.'); return; }
```

3. In the dispatch block (`incus-control/public/app.js:3120-3124`), add a branch:

```js
    else if (kind === 'updates') await loadUpdatesCenter();
```

4. Add `loadUpdatesCenter`, following `loadAuditCenter`'s structural pattern (cross-server, populates `#center-overview` and `#center-resources`, leaves `#center-health`/`#center-actions` with a short explanatory note):

```js
async function loadUpdatesCenter() {
  let data;
  try { data = await api('GET', '/api/updates'); }
  catch (e) { $('#center-overview').innerHTML = `<div class="center-empty">Unable to load update status: ${escapeHtml(e.message)}</div>`; return; }
  const daemonEntries = Object.entries(data.daemon || {});
  const outdatedCount = daemonEntries.filter(([, d]) => d.outdated).length;
  const mismatchedCount = daemonEntries.filter(([, d]) => d.mismatched).length;
  const latest = data.latestIncusVersion ? data.latestIncusVersion.version : 'unknown';
  $('#center-health-label').textContent = (outdatedCount || mismatchedCount) ? 'Attention' : 'Current';
  $('#center-health-score').textContent = (outdatedCount || mismatchedCount) ? `${outdatedCount + mismatchedCount} flagged` : 'Up to date';
  $('#center-recommendation-title').textContent = (outdatedCount || mismatchedCount) ? 'Some servers need attention' : 'Everything is current';
  $('#center-recommendation-text').textContent = `Latest known Incus release: ${latest}.`;
  $('#center-overview').innerHTML = `<div class="center-grid">${centerMetric('Latest Incus release', latest, 'From GitHub, checked daily')}${centerMetric('Servers outdated', String(outdatedCount), 'Behind the latest release')}${centerMetric('Version mismatches', String(mismatchedCount), 'Cluster members disagree')}</div>`;
  const rows = daemonEntries.map(([serverId, d]) => {
    const name = (servers.find((s) => s.id === serverId) || {}).name || serverId;
    const flags = [d.outdated ? 'outdated' : '', d.mismatched ? 'mismatched' : ''].filter(Boolean).join(', ') || 'current';
    return `<tr><td>${escapeHtml(name)}</td><td>${escapeHtml(d.version || 'unknown')}</td><td>${escapeHtml(flags)}</td></tr>`;
  }).join('');
  $('#center-resources').innerHTML = `<div class="center-table-wrap"><table><thead><tr><th>Server</th><th>Version</th><th>Status</th></tr></thead><tbody>${rows || '<tr><td colspan="3" class="center-empty">No servers scanned yet.</td></tr>'}</tbody></table></div>`;
  ['center-health', 'center-actions'].forEach((id) => { $('#' + id).innerHTML = '<div class="center-empty">Image freshness and guest package updates will appear here in a later update.</div>'; });
}
```

5. Wire the nav click, alongside the existing `#nav-audit` wiring (`incus-control/public/app.js:3419`):

```js
$('#nav-updates').addEventListener('click', () => openCenter('updates'));
```

- [ ] **Step 4: Run to verify it passes**

Run: `cd incus-control && node --check public/app.js && node --test test/updates-ui.test.js`
Expected: `node --check` prints nothing (valid syntax); tests PASS (3 tests)

Then the full suite: `cd incus-control && node --test`
Expected: PASS, 0 fail.

- [ ] **Step 5: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/test/updates-ui.test.js
git commit -m "feat(incus-control): Updates center UI (daemon version summary + per-server table)"
```

---

### Task 8: Deploy

**Files:** none (operational task)

- [ ] **Step 1: Full suite green**

Run: `cd incus-control && node --test`
Expected: PASS, 0 fail (whatever the total count is at this point — confirm no regression from the baseline before this plan started).

- [ ] **Step 2: Build, push, deploy**

Follow the exact pattern used for every prior release this project (see Global Constraints): build `incus-control:vNN` (next number after whatever is currently live), push to the in-cluster registry, merge the working branch to `main` (ff-only), bump `k8s/incus-control/deployment.yaml`, push `main`, ArgoCD hard-refresh (`kubectl -n argocd annotate application incus-control argocd.argoproj.io/refresh=hard --overwrite`), poll until the pod reports `1/1 Running` on the new tag.

- [ ] **Step 3: Live check**

Open the panel, hard-reload (`Ctrl+Shift+R`), click the new **Updates** nav item, confirm it loads without selecting a server first and shows at least one server's daemon version (may show "outdated: false" against whatever GitHub reports as latest, or may show a real outdated flag — either is a valid confirmation, since the point is that live data renders without error).

- [ ] **Step 4: Update memory**

Append a note to `project_incus_control_panel.md` recording: Update Awareness Phase 1 shipped on `:vNN`, what it covers (daemon version + 2 alert rules), and that Phases 2 (image freshness) and 3 (guest OS package updates) are still open, per the design spec at `docs/superpowers/specs/2026-08-03-incus-control-update-awareness-design.md`.
