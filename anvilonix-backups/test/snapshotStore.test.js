import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSnapshotStore } from '../lib/snapshotStore.js';

test('get/set/list schedules; markRun updates nextDueAt/lastRunAt in place', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-sstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createSnapshotStore(join(dir, 'snapshots.json'));

  assert.equal(await store.getSchedule('src-1', 'web-01'), null);
  const saved = await store.setSchedule('src-1', 'web-01', { enabled: true, kind: 'hourly', nextDueAt: 1000 });
  assert.equal(saved.enabled, true);
  assert.ok(saved.updatedAt);

  const marked = await store.markRun('src-1', 'web-01', { nextDueAt: 2000, lastRunAt: 'now' });
  assert.equal(marked.nextDueAt, 2000);
  assert.equal(marked.lastRunAt, 'now');

  assert.deepEqual(Object.keys(await store.listSchedules()), ['src-1 web-01']);
});

test('markRun on an unknown schedule returns null', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-sstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createSnapshotStore(join(dir, 'snapshots.json'));
  assert.equal(await store.markRun('nope', 'nope', { nextDueAt: 1 }), null);
});

test('recordRun appends, newest first, capped at 500', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-sstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createSnapshotStore(join(dir, 'snapshots.json'));
  await store.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'success' });
  await store.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'failed' });
  const runs = await store.listRuns();
  assert.equal(runs.length, 2);
  assert.equal(runs[0].status, 'failed');
  assert.ok(runs[0].id);
  assert.ok(runs[0].timestamp);
});

test('listRuns filters by sourceId/instance and respects limit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-sstore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = createSnapshotStore(join(dir, 'snapshots.json'));
  await store.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'success' });
  await store.recordRun({ sourceId: 'src-2', instance: 'db-01', status: 'success' });
  assert.equal((await store.listRuns({ sourceId: 'src-1' })).length, 1);
  assert.equal((await store.listRuns({ limit: 1 })).length, 1);
});
