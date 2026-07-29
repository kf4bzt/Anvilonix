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

test('tick fires an alert, and resolves it next tick when cleared', async () => {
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
  assert.equal(posts.length, 0); // no webhook configured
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
