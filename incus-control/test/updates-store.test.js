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
