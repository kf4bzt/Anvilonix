# Notifications & Alerts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Detect four failure conditions per server, raise/auto-resolve alerts, show them in an in-app feed, and optionally POST them to a webhook.

**Architecture:** Pure rule logic (`alertRules.js`) + pure webhook formatting (`alertWebhook.js`) are unit-tested in isolation. A PVC-backed `alertStore.js` holds config/active/history/evaluator-state. An `alertEvaluator.js` tick (backup-scheduler pattern) gathers signals (`alertSignals.js`), evaluates, diffs, delivers, and persists. Evaluator + webhook poster are injected so no test touches a real network or timer.

**Tech Stack:** Node/Express ESM, `node --test` + `supertest`, vanilla `public/app.js` (string-assertion tests). Reuses `secretBox` + optional `BACKUP_SECRET`.

## Global Constraints

- No build step. Pure/server logic gets real `node --test` + supertest; front-end via string-assertion. No test spawns a timer — the evaluator is tested via `tick()` with an injected clock + fake gatherer/poster/stores.
- Evaluator safe without leader election (`replicas: 1` + `Recreate`). Constructed in `createApp`, `.start()`ed only in the runtime block.
- Alert key is `serverId:rule:subject` (subject = pool/instance/member name or run id; empty for server-level) — stable so re-evaluation dedups.
- Rules: server-unreachable & backup-failed = `critical`; storage-pressure `warning` (`critical` ≥95%); member-down & instance-down = `warning`. instance-down only fires for an instance previously **observed Running** (persisted seen-running set). backup-failed is event-based (point-in-time, history only), tracked by a last-run cursor.
- Webhook secret encrypted via `secretBox` (`BACKUP_SECRET`); setting a webhook secret while `BACKUP_SECRET` is unset → 501. In-app alerts always work.
- Gating: alert config + webhook = **admin**; ack = **operator**; view feed = any authenticated.
- Deploy target image: `192.168.1.156:5000/incus-control:v46`; manifest `k8s/incus-control/deployment.yaml`.
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Pure rule logic (`lib/alertRules.js`)

**Files:**
- Create: `incus-control/lib/alertRules.js`
- Test: `incus-control/test/alert-rules.test.js`

**Interfaces:**
- Produces: `DEFAULT_RULES`, `evaluateServer(signals, config, seenRunning)` → `{ firing, seenRunning }`, `diffAlerts(activeMap, firing, nowIso)` → `{ toFire, toResolve, nextActive }`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateServer, diffAlerts, DEFAULT_RULES } from '../lib/alertRules.js';

const cfg = { rules: DEFAULT_RULES };

test('unreachable server fires one critical alert and skips other rules', () => {
  const { firing } = evaluateServer({ serverId: 's', serverName: 'h', reachable: false, pools: [{ name: 'p', used: 10, total: 10 }] }, cfg, []);
  assert.equal(firing.length, 1);
  assert.equal(firing[0].rule, 'server-unreachable');
  assert.equal(firing[0].severity, 'critical');
});

test('storage-pressure fires at/over threshold with escalating severity', () => {
  const s = { serverId: 's', serverName: 'h', reachable: true, pools: [{ name: 'a', used: 90, total: 100 }, { name: 'b', used: 50, total: 100 }, { name: 'c', used: 96, total: 100 }] };
  const firing = evaluateServer(s, cfg, []).firing.filter((f) => f.rule === 'storage-pressure');
  assert.deepEqual(firing.map((f) => f.subject).sort(), ['a', 'c']);
  assert.equal(firing.find((f) => f.subject === 'c').severity, 'critical');
});

test('instance-down only fires after the instance was seen Running', () => {
  const stopped = { serverId: 's', serverName: 'h', reachable: true, instances: [{ name: 'web', status: 'Stopped' }] };
  assert.equal(evaluateServer(stopped, cfg, []).firing.some((f) => f.rule === 'instance-down'), false); // never seen running
  const seen = evaluateServer({ ...stopped, instances: [{ name: 'web', status: 'Running' }] }, cfg, []).seenRunning;
  assert.ok(seen.includes('s:web'));
  assert.equal(evaluateServer(stopped, cfg, seen).firing.some((f) => f.rule === 'instance-down'), true);
});

test('member-down fires for Evacuated/Offline', () => {
  const s = { serverId: 's', serverName: 'h', reachable: true, members: [{ name: 'n1', status: 'Online' }, { name: 'n2', status: 'Offline' }] };
  const firing = evaluateServer(s, cfg, []).firing.filter((f) => f.rule === 'member-down');
  assert.deepEqual(firing.map((f) => f.subject), ['n2']);
});

test('diffAlerts fires new, resolves gone, dedups existing', () => {
  const firing = [{ key: 's:a:', rule: 'a', serverId: 's', subject: '', severity: 'warning', title: 't', message: 'm' }];
  const first = diffAlerts({}, firing, '2026-01-01T00:00:00Z');
  assert.equal(first.toFire.length, 1);
  const second = diffAlerts(first.nextActive, firing, '2026-01-02T00:00:00Z');
  assert.equal(second.toFire.length, 0); // dedup
  assert.equal(second.nextActive['s:a:'].firstSeen, '2026-01-01T00:00:00Z'); // preserved
  const cleared = diffAlerts(first.nextActive, [], '2026-01-03T00:00:00Z');
  assert.equal(cleared.toResolve.length, 1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/alert-rules.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `lib/alertRules.js`**

```js
// Pure alert rule evaluation. No I/O.

export const DEFAULT_RULES = {
  serverUnreachable: { enabled: true },
  storagePressure: { enabled: true, thresholdPct: 85 },
  memberDown: { enabled: true },
  instanceDown: { enabled: true },
  backupFailed: { enabled: true },
};

const mk = (serverId, rule, subject, severity, title, message) => ({
  key: `${serverId}:${rule}:${subject}`, rule, serverId, subject, severity, title, message,
});

export function evaluateServer(signals, config, seenRunning) {
  const rules = { ...DEFAULT_RULES, ...(config && config.rules) };
  const seen = new Set(seenRunning || []);
  const firing = [];
  const serverId = signals.serverId;
  const name = signals.serverName || serverId;

  if (!signals.reachable) {
    if (rules.serverUnreachable.enabled) firing.push(mk(serverId, 'server-unreachable', '', 'critical', `${name} is unreachable`, `The Incus API for ${name} is not responding.`));
    return { firing, seenRunning: [...seen] };
  }

  if (rules.storagePressure.enabled) {
    const th = Number(rules.storagePressure.thresholdPct) || 85;
    for (const p of signals.pools || []) {
      if (p.total > 0) {
        const pct = Math.round((p.used / p.total) * 100);
        if (pct >= th) firing.push(mk(serverId, 'storage-pressure', p.name, pct >= 95 ? 'critical' : 'warning', `Storage pool ${p.name} at ${pct}%`, `Pool ${p.name} on ${name} is ${pct}% full (threshold ${th}%).`));
      }
    }
  }

  if (rules.memberDown.enabled) {
    for (const m of signals.members || []) {
      if (m.status === 'Evacuated' || m.status === 'Offline') firing.push(mk(serverId, 'member-down', m.name, 'warning', `Cluster member ${m.name} is ${m.status}`, `Member ${m.name} on ${name} is ${m.status}.`));
    }
  }

  for (const i of signals.instances || []) {
    const rk = `${serverId}:${i.name}`;
    if (i.status === 'Running') seen.add(rk);
    else if (i.status === 'Stopped' && seen.has(rk) && rules.instanceDown.enabled) {
      firing.push(mk(serverId, 'instance-down', i.name, 'warning', `${i.name} is stopped`, `Instance ${i.name} on ${name} was running and is now stopped.`));
    }
  }

  return { firing, seenRunning: [...seen] };
}

export function diffAlerts(activeMap, firing, nowIso = new Date().toISOString()) {
  const active = activeMap || {};
  const byKey = new Map((firing || []).map((f) => [f.key, f]));
  const toFire = [];
  const toResolve = [];
  const nextActive = {};
  for (const [key, f] of byKey) {
    const existing = active[key];
    nextActive[key] = { ...f, state: 'active', firstSeen: existing ? existing.firstSeen : nowIso, lastSeen: nowIso };
    if (!existing) toFire.push(nextActive[key]);
  }
  for (const [key, a] of Object.entries(active)) {
    if (!byKey.has(key)) toResolve.push({ ...a, state: 'resolved', resolvedAt: nowIso });
  }
  return { toFire, toResolve, nextActive };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/alert-rules.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/alertRules.js incus-control/test/alert-rules.test.js
git commit -m "feat(incus-control): pure alert rule evaluation + diff"
```

---

### Task 2: Webhook formatting + poster (`lib/alertWebhook.js`)

**Files:**
- Create: `incus-control/lib/alertWebhook.js`
- Test: `incus-control/test/alert-webhook.test.js`

**Interfaces:**
- Produces: `formatWebhook(flavor, event)` (pure), `postWebhook({ url, flavor, authHeader, authValue }, event)` → Promise (real HTTP; injected/faked elsewhere).

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatWebhook } from '../lib/alertWebhook.js';

const ev = { severity: 'critical', title: 'web is down', message: 'details', serverId: 's', state: 'firing' };

test('generic flavor is our JSON envelope', () => {
  const b = formatWebhook('generic', ev);
  assert.equal(b.event, 'firing');
  assert.equal(b.title, 'web is down');
  assert.equal(b.serverId, 's');
});

test('slack uses text, discord uses content, resolved is marked', () => {
  assert.match(formatWebhook('slack', ev).text, /\[critical\] web is down/);
  assert.match(formatWebhook('discord', ev).content, /web is down/);
  assert.match(formatWebhook('slack', { ...ev, state: 'resolved' }).text, /resolved/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/alert-webhook.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `lib/alertWebhook.js`**

```js
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

export function formatWebhook(flavor, event) {
  const line = `[${event.severity}] ${event.title}${event.state === 'resolved' ? ' (resolved)' : ''} — ${event.message}`;
  if (flavor === 'slack') return { text: line };
  if (flavor === 'discord') return { content: line };
  return { event: event.state === 'resolved' ? 'resolved' : 'firing', severity: event.severity, title: event.title, message: event.message, serverId: event.serverId, ts: new Date().toISOString() };
}

export function postWebhook({ url, flavor, authHeader, authValue }, event) {
  const body = JSON.stringify(formatWebhook(flavor, event));
  const u = new URL(url);
  const lib = u.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = lib.request({
      protocol: u.protocol, hostname: u.hostname, port: u.port || undefined, path: `${u.pathname}${u.search}`, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...(authHeader && authValue ? { [authHeader]: authValue } : {}) },
    }, (res) => {
      res.resume();
      res.on('end', () => (res.statusCode < 400 ? resolve() : reject(Object.assign(new Error(`webhook responded ${res.statusCode}`), { expose: true }))));
    });
    req.on('error', (e) => { e.expose = true; reject(e); });
    req.setTimeout(8000, () => req.destroy(new Error('webhook timed out')));
    req.write(body); req.end();
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/alert-webhook.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/alertWebhook.js incus-control/test/alert-webhook.test.js
git commit -m "feat(incus-control): webhook formatting (generic/slack/discord) + poster"
```

---

### Task 3: Persisted `alertStore`

**Files:**
- Create: `incus-control/lib/alertStore.js`
- Test: `incus-control/test/alert-store.test.js`

**Interfaces:**
- Produces: `createAlertStore(path)` → `{ getEvaluatorInputs, persistEvaluation, snapshot, getConfig, updateConfig, ack }`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAlertStore } from '../lib/alertStore.js';

async function tmp() { const dir = await mkdtemp(join(tmpdir(), 'alert-')); return createAlertStore(join(dir, 'alerts.json')); }

test('defaults include all rules; updateConfig merges', async () => {
  const s = await tmp();
  const cfg = await s.getConfig();
  assert.equal(cfg.rules.storagePressure.thresholdPct, 85);
  const up = await s.updateConfig({ rules: { storagePressure: { enabled: true, thresholdPct: 90 } } });
  assert.equal(up.rules.storagePressure.thresholdPct, 90);
  assert.equal(up.rules.serverUnreachable.enabled, true); // untouched rule preserved
});

test('persistEvaluation sets active + prepends history + saves state; snapshot reads back', async () => {
  const s = await tmp();
  const a = { key: 's:x:', rule: 'x', serverId: 's', subject: '', severity: 'warning', title: 't', message: 'm', state: 'active', firstSeen: 'T', lastSeen: 'T' };
  await s.persistEvaluation({ active: { 's:x:': a }, historyAppend: [a], evaluatorState: { seenRunning: ['s:web'], lastRunCursor: 'r1' } });
  const snap = await s.snapshot();
  assert.equal(snap.active.length, 1);
  assert.equal(snap.history.length, 1);
  const inp = await s.getEvaluatorInputs();
  assert.deepEqual(inp.evaluatorState, { seenRunning: ['s:web'], lastRunCursor: 'r1' });
});

test('ack moves an active alert to resolved history', async () => {
  const s = await tmp();
  const a = { key: 's:x:', rule: 'x', serverId: 's', subject: '', severity: 'warning', title: 't', message: 'm', state: 'active', firstSeen: 'T', lastSeen: 'T' };
  await s.persistEvaluation({ active: { 's:x:': a }, historyAppend: [], evaluatorState: { seenRunning: [], lastRunCursor: null } });
  const ok = await s.ack('s:x:');
  assert.equal(ok, true);
  const snap = await s.snapshot();
  assert.equal(snap.active.length, 0);
  assert.equal(snap.history[0].state, 'resolved');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/alert-store.test.js`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `lib/alertStore.js`**

```js
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { DEFAULT_RULES } from './alertRules.js';

const HISTORY_CAP = 500;

export function createAlertStore(path) {
  let queue = Promise.resolve();

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, config: { rules: { ...DEFAULT_RULES }, webhook: null }, active: {}, history: [], evaluatorState: { seenRunning: [], lastRunCursor: null } }; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  function mutate(fn) {
    const run = queue.then(async () => { const data = await read(); const result = await fn(data); await write(data); return result; });
    queue = run.catch(() => {});
    return run;
  }

  return {
    async getConfig() { const d = await read(); return d.config; },
    async updateConfig(patch) {
      return mutate((data) => {
        data.config ||= { rules: { ...DEFAULT_RULES }, webhook: null };
        if (patch.rules) data.config.rules = { ...data.config.rules, ...patch.rules };
        if (patch.webhook !== undefined) data.config.webhook = patch.webhook;
        return data.config;
      });
    },
    async getEvaluatorInputs() { const d = await read(); return { config: d.config, active: d.active || {}, evaluatorState: d.evaluatorState || { seenRunning: [], lastRunCursor: null } }; },
    async persistEvaluation({ active, historyAppend, evaluatorState }) {
      return mutate((data) => {
        data.active = active;
        data.history = [...(historyAppend || []).map((h) => ({ ...h, at: h.resolvedAt || h.lastSeen || new Date().toISOString() })), ...(data.history || [])].slice(0, HISTORY_CAP);
        data.evaluatorState = evaluatorState;
        return true;
      });
    },
    async snapshot() { const d = await read(); return { active: Object.values(d.active || {}), history: d.history || [] }; },
    async ack(key) {
      return mutate((data) => {
        const a = (data.active || {})[key];
        if (!a) return false;
        delete data.active[key];
        data.history = [{ ...a, state: 'resolved', resolvedAt: new Date().toISOString(), at: new Date().toISOString() }, ...(data.history || [])].slice(0, HISTORY_CAP);
        return true;
      });
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd incus-control && node --test test/alert-store.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add incus-control/lib/alertStore.js incus-control/test/alert-store.test.js
git commit -m "feat(incus-control): alertStore (config/active/history/evaluator state)"
```

---

### Task 4: Signal gathering + evaluator (`lib/alertSignals.js`, `lib/alertEvaluator.js`)

**Files:**
- Create: `incus-control/lib/alertSignals.js`, `incus-control/lib/alertEvaluator.js`
- Test: `incus-control/test/alert-evaluator.test.js`

**Interfaces:**
- Produces: `gatherSignals(client, server)` → signals bundle; `createAlertEvaluator({ listServers, gather, alertStore, backupStore, post, clock, intervalMs })` → `{ tick, start, stop }`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAlertStore } from '../lib/alertStore.js';
import { createBackupStore } from '../lib/backupStore.js';
import { createAlertEvaluator } from '../lib/alertEvaluator.js';

async function stores() {
  const dir = await mkdtemp(join(tmpdir(), 'aleval-'));
  return { alertStore: createAlertStore(join(dir, 'a.json')), backupStore: createBackupStore(join(dir, 'b.json')) };
}

test('tick fires an alert, posts it, and resolves it next tick when cleared', async () => {
  const { alertStore, backupStore } = await stores();
  const posts = [];
  let signals = { serverId: 's', serverName: 'h', reachable: false };
  const ev = createAlertEvaluator({
    listServers: async () => [{ id: 's', name: 'h' }],
    gather: async () => signals,
    alertStore, backupStore, clock: () => 1000,
    post: async (_w, e) => { posts.push(e.state); },
  });
  await ev.tick();
  let snap = await alertStore.snapshot();
  assert.equal(snap.active.length, 1);
  assert.equal(snap.active[0].rule, 'server-unreachable');
  // no webhook configured yet -> no posts
  assert.equal(posts.length, 0);
  // now reachable -> resolves
  signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], instances: [], members: [] };
  await ev.tick();
  snap = await alertStore.snapshot();
  assert.equal(snap.active.length, 0);
  assert.equal(snap.history.some((h) => h.state === 'resolved'), true);
});

test('a failed backup run becomes a history alert once (cursor advances)', async () => {
  const { alertStore, backupStore } = await stores();
  await backupStore.recordRun({ serverId: 's', instance: 'web', status: 'failed', error: 'boom' });
  const ev = createAlertEvaluator({ listServers: async () => [], gather: async () => ({}), alertStore, backupStore, clock: () => 1 });
  await ev.tick();
  let snap = await alertStore.snapshot();
  assert.equal(snap.history.filter((h) => h.rule === 'backup-failed').length, 1);
  await ev.tick(); // cursor advanced -> not re-added
  snap = await alertStore.snapshot();
  assert.equal(snap.history.filter((h) => h.rule === 'backup-failed').length, 1);
});

test('webhook posts firing when a webhook is configured', async () => {
  const { alertStore, backupStore } = await stores();
  await alertStore.updateConfig({ webhook: { url: 'http://x', flavor: 'generic' } });
  const posts = [];
  const ev = createAlertEvaluator({ listServers: async () => [{ id: 's', name: 'h' }], gather: async () => ({ serverId: 's', serverName: 'h', reachable: false }), alertStore, backupStore, clock: () => 1, post: async (_w, e) => posts.push(e.state) });
  await ev.tick();
  assert.deepEqual(posts, ['firing']);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/alert-evaluator.test.js`
Expected: FAIL — modules absent.

- [ ] **Step 3: Implement `lib/alertSignals.js`**

```js
// Gather the raw signals the alert rules need from one server's client.
// A throw here means the caller treats the server as unreachable.
export async function gatherSignals(client, server) {
  const instances = await client.listInstances();
  const signals = { serverId: server.id, serverName: server.name, reachable: true, pools: [], members: [], instances: (Array.isArray(instances) ? instances : []).map((i) => ({ name: i.name, status: i.status })) };
  const pools = await client.listStoragePools().catch(() => []);
  signals.pools = await Promise.all((Array.isArray(pools) ? pools : []).map(async (p) => { const r = await client.storagePoolResources(p.name).catch(() => ({})); const s = (r && r.space) || {}; return { name: p.name, used: s.used || 0, total: s.total || 0 }; }));
  const cluster = await client.getCluster().catch(() => ({ enabled: false }));
  if (cluster && cluster.enabled) {
    const raw = await client.listClusterMembers().catch(() => []);
    signals.members = (Array.isArray(raw) ? raw : []).map((m) => ({ name: m.server_name || m.name, status: m.status }));
  }
  return signals;
}
```

- [ ] **Step 4: Implement `lib/alertEvaluator.js`**

```js
import { evaluateServer, diffAlerts } from './alertRules.js';

export function createAlertEvaluator({ listServers, gather, alertStore, backupStore, post, clock = () => Date.now(), intervalMs = 60000 }) {
  let timer = null;
  let ticking = false;

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const { config, active, evaluatorState } = await alertStore.getEvaluatorInputs();
      const nowIso = new Date(clock()).toISOString();
      let seenRunning = evaluatorState.seenRunning || [];
      let allFiring = [];
      for (const server of await listServers()) {
        const signals = await gather(server);
        const r = evaluateServer(signals, config, seenRunning);
        seenRunning = r.seenRunning;
        allFiring = allFiring.concat(r.firing);
      }
      const { toFire, toResolve, nextActive } = diffAlerts(active, allFiring, nowIso);

      // backup-failed: event-based, history only, tracked by cursor
      const backupEvents = [];
      let lastRunCursor = evaluatorState.lastRunCursor || null;
      const backupEnabled = !config.rules || !config.rules.backupFailed || config.rules.backupFailed.enabled !== false;
      if (backupEnabled && backupStore) {
        const runs = await backupStore.listRuns({ limit: 100 });
        const idx = lastRunCursor ? runs.findIndex((r) => r.id === lastRunCursor) : runs.length;
        const fresh = idx === -1 ? runs : runs.slice(0, idx);
        for (const run of fresh.filter((r) => r.status === 'failed')) {
          backupEvents.push({ key: `${run.serverId}:backup-failed:${run.id}`, rule: 'backup-failed', serverId: run.serverId, subject: run.instance, severity: 'critical', title: `Backup failed: ${run.instance}`, message: run.error || 'backup run failed', state: 'resolved', firstSeen: run.startedAt || nowIso, resolvedAt: nowIso });
        }
        if (runs[0]) lastRunCursor = runs[0].id;
      }

      if (config.webhook && post) {
        for (const a of toFire) await post(config.webhook, { ...a, state: 'firing' }).catch(() => {});
        for (const a of toResolve) await post(config.webhook, { ...a, state: 'resolved' }).catch(() => {});
        for (const a of backupEvents) await post(config.webhook, { ...a, state: 'firing' }).catch(() => {});
      }

      const historyAppend = [...toFire.map((a) => ({ ...a })), ...toResolve, ...backupEvents];
      await alertStore.persistEvaluation({ active: nextActive, historyAppend, evaluatorState: { seenRunning, lastRunCursor } });
    } finally { ticking = false; }
  }

  return {
    tick,
    start() { if (timer) return; timer = setInterval(() => { tick().catch(() => {}); }, intervalMs); if (timer.unref) timer.unref(); tick().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
  };
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `cd incus-control && node --test test/alert-evaluator.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add incus-control/lib/alertSignals.js incus-control/lib/alertEvaluator.js incus-control/test/alert-evaluator.test.js
git commit -m "feat(incus-control): alert signal gathering + in-pod evaluator"
```

---

### Task 5: Routes + wiring

**Files:**
- Create: `incus-control/routes/alerts.js`
- Modify: `incus-control/server.js` (store, evaluator, poster, gatherer; mount; start in runtime; createApp params)
- Modify: `incus-control/test/_agent.js` (thread `alertDataPath`, `postWebhook` fake)
- Test: `incus-control/test/alerts-api.test.js`

**Interfaces:**
- Consumes: `getAlertStore`, `getBackupSecret`, injected `postWebhook`.
- Produces: `GET /api/alerts`, `POST /api/alerts/:key/ack`, `GET/PUT /api/alert-config`, `POST /api/alert-config/test`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function app(posts = []) {
  return makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'view', role: 'viewer' }], backupSecret: 'sek', postWebhook: async (w, e) => { posts.push({ w, e }); } });
}

test('feed is any-authed; config is admin-only; secret is write-only', async () => {
  const { app: a } = await app();
  const view = await loggedInAgent(a, 'pw', 'view');
  assert.equal((await view.get('/api/alerts')).status, 200);
  assert.equal((await view.get('/api/alert-config')).status, 403);
  const admin = await loggedInAgent(a);
  const put = await admin.put('/api/alert-config').send({ rules: { storagePressure: { enabled: true, thresholdPct: 70 } }, webhook: { url: 'http://x', flavor: 'slack', secret: { token: 'T' } } });
  assert.equal(put.status, 200);
  const got = await admin.get('/api/alert-config');
  assert.equal(got.body.config.rules.storagePressure.thresholdPct, 70);
  assert.equal(got.body.config.webhook.secretEnc, undefined);      // never returned
  assert.equal(got.body.webhookConfigured, true);
  assert.equal(JSON.stringify(got.body).includes('"T"'), false);   // token never leaves
});

test('test-webhook posts via the injected poster; ack is operator', async () => {
  const posts = [];
  const { app: a } = await app(posts);
  const admin = await loggedInAgent(a);
  await admin.put('/api/alert-config').send({ webhook: { url: 'http://x', flavor: 'generic' } });
  const res = await admin.post('/api/alert-config/test');
  assert.equal(res.status, 200);
  assert.equal(posts.length, 1);
  const view = await loggedInAgent(a, 'pw', 'view');
  assert.equal((await view.post('/api/alerts/s:x:/ack')).status, 403); // viewer can't ack
});

test('setting a webhook secret without BACKUP_SECRET is 501', async () => {
  const { app: a } = await makeApp({ backupSecret: '' });
  const admin = await loggedInAgent(a);
  const res = await admin.put('/api/alert-config').send({ webhook: { url: 'http://x', flavor: 'generic', secret: { token: 'T' } } });
  assert.equal(res.status, 501);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/alerts-api.test.js`
Expected: FAIL — routes/wiring absent.

- [ ] **Step 3: Implement `routes/alerts.js`**

```js
import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';

export function alertRoutes({ getAlertStore, getBackupSecret, postWebhook }) {
  const router = Router();
  const admin = requireRole('admin');
  const operator = requireRole('operator');

  router.get('/api/alerts', asyncHandler(async (_req, res) => {
    res.json(await getAlertStore().snapshot());
  }));

  router.post('/api/alerts/:key/ack', operator, asyncHandler(async (req, res) => {
    const ok = await getAlertStore().ack(req.params.key);
    res.status(ok ? 200 : 404).json({ ok });
  }));

  router.get('/api/alert-config', admin, asyncHandler(async (_req, res) => {
    const cfg = await getAlertStore().getConfig();
    const webhook = cfg.webhook ? { url: cfg.webhook.url, flavor: cfg.webhook.flavor, authHeader: cfg.webhook.authHeader || '' } : null;
    res.json({ config: { rules: cfg.rules, webhook }, webhookConfigured: !!cfg.webhook });
  }));

  router.put('/api/alert-config', admin, asyncHandler(async (req, res) => {
    const patch = {};
    if (req.body && req.body.rules) patch.rules = req.body.rules;
    if (req.body && req.body.webhook !== undefined) {
      const w = req.body.webhook;
      if (!w) patch.webhook = null;
      else {
        const existing = (await getAlertStore().getConfig()).webhook || {};
        const webhook = { url: String(w.url || ''), flavor: ['generic', 'slack', 'discord'].includes(w.flavor) ? w.flavor : 'generic', authHeader: String(w.authHeader || ''), secretEnc: existing.secretEnc || null };
        if (w.secret && Object.keys(w.secret).length) {
          if (!getBackupSecret()) return res.status(501).json({ error: 'webhook secret requires BACKUP_SECRET' });
          webhook.secretEnc = encryptSecret(w.secret, getBackupSecret());
        }
        patch.webhook = webhook;
      }
    }
    await getAlertStore().updateConfig(patch);
    res.json({ ok: true });
  }));

  router.post('/api/alert-config/test', admin, asyncHandler(async (_req, res) => {
    const cfg = await getAlertStore().getConfig();
    if (!cfg.webhook) return res.status(400).json({ error: 'no webhook configured' });
    const authValue = cfg.webhook.secretEnc && getBackupSecret() ? decryptSecret(cfg.webhook.secretEnc, getBackupSecret()).token : undefined;
    await postWebhook({ url: cfg.webhook.url, flavor: cfg.webhook.flavor, authHeader: cfg.webhook.authHeader, authValue }, { severity: 'info', title: 'Test alert', message: 'This is a test from Incus Control.', serverId: '', state: 'firing' });
    res.json({ ok: true });
  }));

  return router;
}
```

- [ ] **Step 4: Wire `server.js`**

Add imports:

```js
import { alertRoutes } from './routes/alerts.js';
import { createAlertStore } from './lib/alertStore.js';
import { createAlertEvaluator } from './lib/alertEvaluator.js';
import { gatherSignals } from './lib/alertSignals.js';
import { postWebhook as realPostWebhook } from './lib/alertWebhook.js';
```

Add `createApp` params (default `postWebhook` to the real one; `alertDataPath` like the others):

```js
export function createApp({ configPath, usersPath, serversPath, recoveryMetadataPath, operationalDataPath, backupDataPath, alertDataPath, backupSecret = process.env.BACKUP_SECRET || '', clientFactory, fetchRemoteImages, discoverFingerprint, openBackupStream, makeUploader = realMakeUploader, postWebhook = realPostWebhook } = {}) {
```

After `backupStore`/`backupScheduler` block, add the alert store + evaluator (construct only):

```js
  const alertStore = createAlertStore(alertDataPath || join(__dirname, 'data', 'alerts.json'));
  app.locals.alertStore = alertStore;
  const alertPost = (webhook, event) => {
    const authValue = webhook.secretEnc && backupSecret ? decryptSecret(webhook.secretEnc, backupSecret).token : undefined;
    return postWebhook({ url: webhook.url, flavor: webhook.flavor, authHeader: webhook.authHeader, authValue }, event);
  };
  const alertEvaluator = createAlertEvaluator({
    listServers: () => serverStore.list(),
    gather: async (server) => { try { const c = await resolvedClientFactory(server); return await gatherSignals(c, server); } catch { return { serverId: server.id, serverName: server.name, reachable: false }; } },
    alertStore, backupStore, post: alertPost,
  });
  app.locals.alertEvaluator = alertEvaluator;
```

Mount the routes:

```js
  app.use(alertRoutes({ getAlertStore: () => alertStore, getBackupSecret: () => backupSecret, postWebhook }));
```

Start the evaluator in the runtime block (next to the backup scheduler start):

```js
  app.locals.alertEvaluator.start();
```

- [ ] **Step 5: Thread through `_agent.js`**

Add `alertDataPath` (temp) and pass it, plus a `postWebhook` param, to `createApp`:

```js
export async function makeApp({ users = [], clientFactory = () => ({}), fetchRemoteImages, discoverFingerprint, openBackupStream, backupSecret, makeUploader, postWebhook } = {}) {
```
and add `const alertDataPath = join(dir, 'alerts.json');` and include `alertDataPath, postWebhook` in the `createApp` call.

- [ ] **Step 6: Run test + syntax**

Run: `cd incus-control && node --test test/alerts-api.test.js && node --check server.js routes/alerts.js`
Expected: PASS, no syntax errors.

- [ ] **Step 7: Commit**

```bash
git add incus-control/routes/alerts.js incus-control/server.js incus-control/test/_agent.js incus-control/test/alerts-api.test.js
git commit -m "feat(incus-control): alert routes + evaluator wiring"
```

---

### Task 6: Front-end — bell feed + alert config

**Files:**
- Modify: `incus-control/public/index.html` (topbar bell + `#alerts-dialog` + `#alert-config-dialog`)
- Modify: `incus-control/public/app.js` (poll alerts, render feed/badge, ack, config UI)
- Modify: `incus-control/public/styles.css` (minor)
- Test: `incus-control/test/alerts-ui.test.js`

**Interfaces:**
- Consumes: Task 5 routes; existing helpers + the dashboard poll.
- Produces: `loadAlerts()`, `openAlerts()`, `openAlertConfig()`, `saveAlertConfig()` in `app.js`; ids `alerts-bell`, `alerts-badge`, `alerts-dialog`, `alert-config-dialog`.

- [ ] **Step 1: Write the failing test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('topbar has an alerts bell with a badge and a feed dialog', () => {
  assert.match(html, /id="alerts-bell"/);
  assert.match(html, /id="alerts-badge"/);
  assert.match(html, /id="alerts-dialog"/);
  assert.match(js, /function loadAlerts/);
  assert.match(js, /\/api\/alerts/);
});

test('admin alert config UI (rules + webhook + test) exists', () => {
  assert.match(html, /id="alert-config-dialog"/);
  assert.match(html, /id="ac-webhook-url"/);
  assert.match(js, /function saveAlertConfig/);
  assert.match(js, /\/api\/alert-config\/test/);
  assert.match(js, /\/ack`/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd incus-control && node --test test/alerts-ui.test.js`
Expected: FAIL — ids/functions absent.

- [ ] **Step 3: Add the bell to the topbar + dialogs in `index.html`**

In the `.topbar`, before `.topbar-user`, add:

```html
        <button id="alerts-bell" class="topbar-bell" type="button" title="Alerts">🔔<span id="alerts-badge" class="nav-status-badge hidden">0</span></button>
```

Add the two dialogs adjacent to the other dialogs:

```html
<dialog id="alerts-dialog">
  <div class="images-head">
    <h2>Alerts</h2>
    <span class="spacer"></span>
    <button type="button" id="alerts-config-open" class="ghost op-only">Configure…</button>
    <button type="button" id="alerts-close">Close</button>
  </div>
  <div id="alerts-active"><p class="events-empty">No active alerts.</p></div>
  <h3>Recent</h3>
  <div id="alerts-history"><p class="events-empty">—</p></div>
</dialog>

<dialog id="alert-config-dialog">
  <div class="images-head"><h2>Alert configuration</h2><span class="spacer"></span><button type="button" id="ac-close">Close</button></div>
  <div class="snap-row">
    <label><input type="checkbox" id="ac-rule-unreachable" checked /> Server unreachable</label>
    <label><input type="checkbox" id="ac-rule-storage" checked /> Storage pressure ≥ <input id="ac-storage-threshold" type="number" min="1" max="100" value="85" style="width:4rem" />%</label>
    <label><input type="checkbox" id="ac-rule-member" checked /> Member down</label>
    <label><input type="checkbox" id="ac-rule-instance" checked /> Instance down</label>
    <label><input type="checkbox" id="ac-rule-backup" checked /> Backup failed</label>
  </div>
  <h3>Webhook (optional)</h3>
  <div class="snap-row">
    <label>URL <input id="ac-webhook-url" placeholder="https://…" /></label>
    <label>Flavor <select id="ac-webhook-flavor"><option value="generic">Generic JSON</option><option value="slack">Slack</option><option value="discord">Discord</option></select></label>
    <label>Auth header <input id="ac-webhook-authheader" placeholder="Authorization" /></label>
    <label>Auth token <input id="ac-webhook-token" type="password" autocomplete="off" placeholder="(unchanged)" /></label>
  </div>
  <div class="snap-row"><button type="button" id="ac-save">Save</button><button type="button" id="ac-test" class="ghost">Send test</button><span id="ac-status" class="muted"></span></div>
</dialog>
```

- [ ] **Step 4: Add the JS to `app.js`**

```js
let alertsActiveCount = 0;

async function loadAlerts() {
  try {
    const { active, history } = await api('GET', '/api/alerts');
    alertsActiveCount = active.length;
    const badge = $('#alerts-badge');
    if (badge) { badge.textContent = String(active.length); badge.classList.toggle('hidden', active.length === 0); }
    const renderRow = (a) => `<div class="snap-row alert-${escapeHtml(a.severity)}"><div><strong>${escapeHtml(a.title)}</strong><small class="muted"> ${escapeHtml(a.message)}</small></div>${a.state !== 'resolved' && ['operator', 'admin'].includes(document.body.dataset.role) ? `<button class="ghost compact" data-ack="${escapeHtml(a.key)}" type="button">Ack</button>` : ''}</div>`;
    const act = $('#alerts-active'); if (act) act.innerHTML = active.length ? active.map(renderRow).join('') : '<p class="events-empty">No active alerts.</p>';
    const his = $('#alerts-history'); if (his) his.innerHTML = history.length ? history.slice(0, 30).map(renderRow).join('') : '<p class="events-empty">—</p>';
    act?.querySelectorAll('[data-ack]').forEach((b) => b.addEventListener('click', () => ackAlert(b.dataset.ack)));
  } catch { /* feed unavailable; leave badge as-is */ }
}

function openAlerts() { $('#alerts-dialog').showModal(); loadAlerts(); }

async function ackAlert(key) {
  try { await api('POST', `/api/alerts/${encodeURIComponent(key)}/ack`); await loadAlerts(); }
  catch (e) { toast(e.message, 'error'); }
}

async function openAlertConfig() {
  $('#alert-config-dialog').showModal();
  try {
    const { config } = await api('GET', '/api/alert-config');
    const r = config.rules || {};
    $('#ac-rule-unreachable').checked = r.serverUnreachable?.enabled !== false;
    $('#ac-rule-storage').checked = r.storagePressure?.enabled !== false;
    $('#ac-storage-threshold').value = r.storagePressure?.thresholdPct ?? 85;
    $('#ac-rule-member').checked = r.memberDown?.enabled !== false;
    $('#ac-rule-instance').checked = r.instanceDown?.enabled !== false;
    $('#ac-rule-backup').checked = r.backupFailed?.enabled !== false;
    $('#ac-webhook-url').value = config.webhook?.url || '';
    if (config.webhook?.flavor) $('#ac-webhook-flavor').value = config.webhook.flavor;
    $('#ac-webhook-authheader').value = config.webhook?.authHeader || '';
  } catch (e) { toast(e.message, 'error'); }
}

async function saveAlertConfig() {
  const rules = {
    serverUnreachable: { enabled: $('#ac-rule-unreachable').checked },
    storagePressure: { enabled: $('#ac-rule-storage').checked, thresholdPct: Number($('#ac-storage-threshold').value) || 85 },
    memberDown: { enabled: $('#ac-rule-member').checked },
    instanceDown: { enabled: $('#ac-rule-instance').checked },
    backupFailed: { enabled: $('#ac-rule-backup').checked },
  };
  const url = $('#ac-webhook-url').value.trim();
  const webhook = url ? { url, flavor: $('#ac-webhook-flavor').value, authHeader: $('#ac-webhook-authheader').value.trim() } : null;
  if (webhook && $('#ac-webhook-token').value) webhook.secret = { token: $('#ac-webhook-token').value };
  try { await api('PUT', '/api/alert-config', { rules, webhook }); toast('Alert config saved', 'success'); $('#ac-webhook-token').value = ''; }
  catch (e) { toast(e.message, 'error'); }
}

async function testAlertWebhook() {
  try { await api('POST', '/api/alert-config/test'); toast('Test sent', 'success'); }
  catch (e) { toast(`Test failed: ${e.message}`, 'error'); }
}
```

Wire the controls (near other bottom-of-file wiring):

```js
$('#alerts-bell')?.addEventListener('click', openAlerts);
$('#alerts-close')?.addEventListener('click', () => $('#alerts-dialog').close());
$('#alerts-config-open')?.addEventListener('click', openAlertConfig);
$('#ac-close')?.addEventListener('click', () => $('#alert-config-dialog').close());
$('#ac-save')?.addEventListener('click', saveAlertConfig);
$('#ac-test')?.addEventListener('click', testAlertWebhook);
```

Poll the badge on the existing dashboard refresh — in `refreshDashboard` (or the 10s poll), add a `loadAlerts();` call, and also call it once after login/init (near where `loadServers()` is first invoked).

- [ ] **Step 5: Run test + syntax**

Run: `cd incus-control && node --test test/alerts-ui.test.js && node --check public/app.js`
Expected: PASS, no syntax errors.

- [ ] **Step 6: Commit**

```bash
git add incus-control/public/index.html incus-control/public/app.js incus-control/public/styles.css incus-control/test/alerts-ui.test.js
git commit -m "feat(incus-control): alerts bell feed + admin alert config UI"
```

---

### Task 7: Full verification + deploy `:v46`

**Files:**
- Modify: `k8s/incus-control/deployment.yaml`

- [ ] **Step 1: Full suite + syntax**

Run: `cd incus-control && node --test && node --check public/app.js server.js`
Expected: all pass; no syntax errors.

- [ ] **Step 2: Build + push image**

```bash
cd /home/kf4bzt/homelab
podman build -t 192.168.1.156:5000/incus-control:v46 incus-control/
podman push --tls-verify=false 192.168.1.156:5000/incus-control:v46
```
Expected: `v46` present in the registry tags list.

- [ ] **Step 3: Merge branch to main**

Use superpowers:finishing-a-development-branch (Option 1: merge locally), verifying tests on the merged result.

- [ ] **Step 4: Bump manifest + push**

`:v45` → `:v46` in `k8s/incus-control/deployment.yaml`; commit and push main.

- [ ] **Step 5: Update memory**

Record Notifications & Alerts (`:v46`) in `project_incus_control_panel.md` + the MEMORY.md hook; note the evaluator polls ~60s, webhook reuses `BACKUP_SECRET`, and remaining M4 sub-projects (update awareness, deployment templates, automation run history).

---

## Self-Review

**Spec coverage:** four rules + backup-failed (Task 1/4), webhook flavors (Task 2), store (Task 3), evaluator + signals (Task 4), routes + wiring + start-in-runtime (Task 5), bell feed + config UI (Task 6), deploy+memory (Task 7). ✅

**Placeholder scan:** every code step carries complete code; no TBD/TODO. ✅

**Type consistency:** `evaluateServer(signals, config, seenRunning)→{firing,seenRunning}` and `diffAlerts(active, firing, nowIso)→{toFire,toResolve,nextActive}` defined Task 1, consumed by the evaluator Task 4. `formatWebhook/postWebhook` defined Task 2, injected in Task 5, faked in tests. `alertStore` methods (`getEvaluatorInputs/persistEvaluation/snapshot/getConfig/updateConfig/ack`) defined Task 3, consumed by evaluator (Task 4) and routes (Task 5). `gatherSignals(client, server)` defined Task 4, used in the server.js gather closure (Task 5). `createAlertEvaluator({listServers,gather,alertStore,backupStore,post,clock,intervalMs})` defined Task 4, constructed Task 5. Webhook secret shape `{ token }` consistent between route encrypt, `alertPost` decrypt, and UI. ✅
