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
  assert.deepEqual(snap, { latestIncusVersion: null, daemon: {}, images: {} });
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

test('snapshot includes an empty images map by default', async () => {
  const s = await store();
  assert.deepEqual((await s.snapshot()).images, {});
});

test('saveImageScan replaces the whole images map (full replace, not merge)', async () => {
  const s = await store();
  await s.saveImageScan({ srv1: { web: { checkedAt: 't1', currentSerial: '20260615_00:00', latestSerial: '20260802_00:00', outdated: true } } });
  assert.deepEqual((await s.snapshot()).images, { srv1: { web: { checkedAt: 't1', currentSerial: '20260615_00:00', latestSerial: '20260802_00:00', outdated: true } } });
  await s.saveImageScan({ srv2: { db: { checkedAt: 't2', currentSerial: '20260801_00:00', latestSerial: '20260801_00:00', outdated: false } } });
  assert.deepEqual(Object.keys((await s.snapshot()).images), ['srv2']); // srv1 is gone
});

test('saveImageScan does not disturb the daemon map or latestIncusVersion', async () => {
  const s = await store();
  await s.saveDaemonScan({ srv1: { checkedAt: 't1', version: '6.3', members: {}, outdated: true, mismatched: false } });
  await s.saveLatestVersion({ version: '6.5', checkedAt: 't1' });
  await s.saveImageScan({ srv1: { web: { checkedAt: 't2', currentSerial: 'a', latestSerial: 'b', outdated: true } } });
  const snap = await s.snapshot();
  assert.deepEqual(snap.daemon.srv1.version, '6.3');
  assert.deepEqual(snap.latestIncusVersion, { version: '6.5', checkedAt: 't1' });
});
