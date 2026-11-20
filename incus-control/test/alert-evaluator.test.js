import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAlertStore } from '../lib/alertStore.js';
import { createAlertEvaluator } from '../lib/alertEvaluator.js';

async function stores() {
  const dir = await mkdtemp(join(tmpdir(), 'aleval-'));
  return { alertStore: createAlertStore(join(dir, 'a.json')) };
}

test('tick fires an alert, and resolves it next tick when cleared', async () => {
  const { alertStore } = await stores();
  const posts = [];
  let signals = { serverId: 's', serverName: 'h', reachable: false };
  const ev = createAlertEvaluator({
    listServers: async () => [{ id: 's', name: 'h' }],
    gather: async () => signals,
    alertStore, clock: () => 1000,
    post: async (_w, e) => { posts.push(e.state); },
  });
  await ev.tick();
  let snap = await alertStore.snapshot();
  assert.equal(snap.active.length, 1);
  assert.equal(snap.active[0].rule, 'server-unreachable');
  assert.equal(posts.length, 0); // no webhook configured
  signals = { serverId: 's', serverName: 'h', reachable: true, pools: [], instances: [], members: [] };
  await ev.tick();
  snap = await alertStore.snapshot();
  assert.equal(snap.active.length, 0);
  assert.equal(snap.history.some((h) => h.state === 'resolved'), true);
});

// Anvilonix's status API (Phase 6) reports only the latest run per source/instance,
// not a full history feed with stable per-run ids the way the old local backupStore
// did — so the cursor is keyed by (sourceId, instance) -> the failed run's own
// finishedAt/startedAt, not a run id. Fires once per *distinct* failed lastRun seen;
// a still-failing resource on a later tick with the identical lastRun must not
// re-fire (confirmed by the exact-cursor-key precondition, not a real re-run).
test('a failed backup run (from Anvilonix status) becomes a history alert once, not re-added while the run doesn\'t change', async () => {
  const { alertStore } = await stores();
  const fetchAnvilonixStatus = async () => ({
    sources: [{ id: 'src-1', name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'aa' }],
    resources: [{ sourceId: 'src-1', instance: 'web', latestBackup: null, backupCount: 0, schedule: null, lastRun: { status: 'failed', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:05Z', error: 'boom' } }],
  });
  const ev = createAlertEvaluator({ listServers: async () => [], gather: async () => ({}), alertStore, clock: () => 1, fetchAnvilonixStatus, getAnvilonixUrl: () => 'http://anvilonix', getAnvilonixStatusToken: () => 'tok' });
  await ev.tick();
  let snap = await alertStore.snapshot();
  assert.equal(snap.history.filter((h) => h.rule === 'backup-failed').length, 1);
  assert.match(snap.history.find((h) => h.rule === 'backup-failed').message, /boom/);
  await ev.tick(); // same lastRun -> cursor already matches, not re-added
  snap = await alertStore.snapshot();
  assert.equal(snap.history.filter((h) => h.rule === 'backup-failed').length, 1);
});

test('a new failed run (different finishedAt) after the cursor advances fires a second history alert', async () => {
  const { alertStore } = await stores();
  let lastRun = { status: 'failed', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:05Z', error: 'first failure' };
  const fetchAnvilonixStatus = async () => ({
    sources: [{ id: 'src-1', name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'aa' }],
    resources: [{ sourceId: 'src-1', instance: 'web', latestBackup: null, backupCount: 0, schedule: null, lastRun }],
  });
  const ev = createAlertEvaluator({ listServers: async () => [], gather: async () => ({}), alertStore, clock: () => 1, fetchAnvilonixStatus, getAnvilonixUrl: () => 'http://anvilonix', getAnvilonixStatusToken: () => 'tok' });
  await ev.tick();
  lastRun = { status: 'failed', startedAt: '2026-01-02T00:00:00Z', finishedAt: '2026-01-02T00:00:05Z', error: 'second failure' };
  await ev.tick();
  const snap = await alertStore.snapshot();
  const entries = snap.history.filter((h) => h.rule === 'backup-failed');
  assert.equal(entries.length, 2);
  assert.ok(entries.some((h) => /first failure/.test(h.message)));
  assert.ok(entries.some((h) => /second failure/.test(h.message)));
});

test('a successful lastRun never fires backup-failed', async () => {
  const { alertStore } = await stores();
  const fetchAnvilonixStatus = async () => ({
    sources: [{ id: 'src-1', name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'aa' }],
    resources: [{ sourceId: 'src-1', instance: 'web', latestBackup: { name: 'b-1', bytes: 1, createdAt: '2026-01-01T00:00:00Z' }, backupCount: 1, schedule: null, lastRun: { status: 'success', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:05Z' } }],
  });
  const ev = createAlertEvaluator({ listServers: async () => [], gather: async () => ({}), alertStore, clock: () => 1, fetchAnvilonixStatus, getAnvilonixUrl: () => 'http://anvilonix', getAnvilonixStatusToken: () => 'tok' });
  await ev.tick();
  const snap = await alertStore.snapshot();
  assert.equal(snap.history.filter((h) => h.rule === 'backup-failed').length, 0);
});

test('backup-failed alert resolves to the local server id when the Anvilonix source matches one by apiUrl+fingerprint, falling back to the raw source id otherwise', async () => {
  const { alertStore } = await stores();
  const fetchAnvilonixStatus = async () => ({
    sources: [
      { id: 'src-1', name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'aa' },
      { id: 'src-2', name: 'unregistered-source', type: 'incus', apiUrl: 'https://y:8443', fingerprint: 'bb' },
    ],
    resources: [
      { sourceId: 'src-1', instance: 'web', latestBackup: null, backupCount: 0, schedule: null, lastRun: { status: 'failed', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:05Z', error: 'a' } },
      { sourceId: 'src-2', instance: 'db', latestBackup: null, backupCount: 0, schedule: null, lastRun: { status: 'failed', startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:00:05Z', error: 'b' } },
    ],
  });
  const ev = createAlertEvaluator({
    listServers: async () => [{ id: 'server-local-1', name: 'lab-01', apiUrl: 'https://x:8443', fingerprint: 'aa' }],
    gather: async () => ({}), alertStore, clock: () => 1, fetchAnvilonixStatus, getAnvilonixUrl: () => 'http://anvilonix', getAnvilonixStatusToken: () => 'tok',
  });
  await ev.tick();
  const snap = await alertStore.snapshot();
  const entries = snap.history.filter((h) => h.rule === 'backup-failed');
  assert.equal(entries.find((h) => h.subject === 'web').serverId, 'server-local-1');
  assert.equal(entries.find((h) => h.subject === 'db').serverId, 'src-2'); // no local match -> falls back to the raw source id
});

test('backup-failed is skipped entirely (no fetch) when Anvilonix isn\'t configured', async () => {
  const { alertStore } = await stores();
  const ev = createAlertEvaluator({ listServers: async () => [], gather: async () => ({}), alertStore, clock: () => 1 });
  await ev.tick();
  const snap = await alertStore.snapshot();
  assert.equal(snap.history.filter((h) => h.rule === 'backup-failed').length, 0);
});

test('webhook posts firing when a webhook is configured', async () => {
  const { alertStore } = await stores();
  await alertStore.updateConfig({ webhook: { url: 'http://x', flavor: 'generic' } });
  const posts = [];
  const ev = createAlertEvaluator({ listServers: async () => [{ id: 's', name: 'h' }], gather: async () => ({ serverId: 's', serverName: 'h', reachable: false }), alertStore, clock: () => 1, post: async (_w, e) => posts.push(e.state) });
  await ev.tick();
  assert.deepEqual(posts, ['firing']);
});

function fakeGitopsStore(items) {
  return { listDrift: async () => items };
}

test('a stale drift item fires exactly once across two consecutive ticks, then resolves once cleared', async () => {
  const { alertStore } = await stores();
  const oldIso = new Date(0).toISOString(); // epoch, always past any threshold at a real clock() time
  const gitopsStore = fakeGitopsStore([{ id: 'd1', serverId: 's', kind: 'update_instance_config', resourceName: 'web', status: 'pending', detectedAt: oldIso }]);
  const ev = createAlertEvaluator({ listServers: async () => [], gather: async () => ({}), alertStore, gitopsStore, clock: () => Date.now() });
  await ev.tick();
  let snap = await alertStore.snapshot();
  assert.equal(snap.active.filter((a) => a.rule === 'gitops-stale-drift').length, 1);
  await ev.tick(); // still there, same drift item -> dedup, not a second history entry
  snap = await alertStore.snapshot();
  assert.equal(snap.active.filter((a) => a.rule === 'gitops-stale-drift').length, 1);
  assert.equal(snap.history.filter((h) => h.rule === 'gitops-stale-drift' && h.state === 'active').length, 1); // only the first tick's transition into "active" is recorded, not the steady-state second tick

  gitopsStore.listDrift = async () => []; // approved/rejected/no longer detected
  await ev.tick();
  snap = await alertStore.snapshot();
  assert.equal(snap.active.filter((a) => a.rule === 'gitops-stale-drift').length, 0);
  assert.equal(snap.history.some((h) => h.rule === 'gitops-stale-drift' && h.state === 'resolved'), true);
});

test('gitopsStaleDrift.enabled: false suppresses the check entirely without calling gitopsStore.listDrift() at all', async () => {
  const { alertStore } = await stores();
  await alertStore.updateConfig({ rules: { gitopsStaleDrift: { enabled: false } } });
  let called = false;
  const gitopsStore = { listDrift: async () => { called = true; return []; } };
  const ev = createAlertEvaluator({ listServers: async () => [], gather: async () => ({}), alertStore, gitopsStore, clock: () => Date.now() });
  await ev.tick();
  assert.equal(called, false);
});

test('a webhook post is issued for a firing stale-drift alert', async () => {
  const { alertStore } = await stores();
  await alertStore.updateConfig({ webhook: { url: 'http://x', flavor: 'generic' } });
  const posts = [];
  const gitopsStore = fakeGitopsStore([{ id: 'd1', serverId: 's', kind: 'update_instance_config', resourceName: 'web', status: 'pending', detectedAt: new Date(0).toISOString() }]);
  const ev = createAlertEvaluator({ listServers: async () => [], gather: async () => ({}), alertStore, gitopsStore, clock: () => Date.now(), post: async (_w, e) => posts.push({ rule: e.rule, state: e.state }) });
  await ev.tick();
  assert.deepEqual(posts, [{ rule: 'gitops-stale-drift', state: 'firing' }]);
});

test('a webhook minimum severity filters what is posted', async () => {
  const { alertStore } = await stores();
  await alertStore.updateConfig({ webhook: { url: 'http://x', flavor: 'generic', minSeverity: 'critical' } });
  const posts = [];
  const ev = createAlertEvaluator({ listServers: async () => [{ id: 's', name: 'h' }], gather: async () => ({ serverId: 's', serverName: 'h', reachable: false }), alertStore, clock: () => 1, post: async (_w, e) => posts.push(e.severity) });
  await ev.tick();
  assert.deepEqual(posts, ['critical']);
  const { alertStore: quiet } = await stores();
  await quiet.updateConfig({ webhook: { url: 'http://x', flavor: 'generic', minSeverity: 'critical' } });
  const none = [];
  const ev2 = createAlertEvaluator({ listServers: async () => [], gather: async () => ({}), alertStore: quiet, gitopsStore: fakeGitopsStore([{ id: 'd1', serverId: 's', kind: 'update_instance_config', resourceName: 'web', status: 'pending', detectedAt: new Date(Date.now() - 36 * 3600e3).toISOString() }]), clock: () => Date.now(), post: async (_w, e) => none.push(e.severity) });
  await ev2.tick();
  assert.deepEqual(none, []);
});
