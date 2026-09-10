import test from 'node:test';
import assert from 'node:assert/strict';
import { performSnapshot, restoreSnapshot, pruneSnapshotRetention } from '../lib/incusSnapshot.js';

test('performSnapshot creates a snap-* named snapshot on the instance', async () => {
  const calls = [];
  const client = { createSnapshot: async (name, spec) => { calls.push({ name, spec }); } };
  const result = await performSnapshot({ client, instance: 'web-01' });
  assert.match(result.name, /^snap-\d{8}-\d{6}$/);
  assert.equal(calls[0].name, 'web-01');
  assert.equal(calls[0].spec.name, result.name);
  assert.equal(calls[0].spec.stateful, false);
});

test('restoreSnapshot stops (best-effort) then restores in place — never deletes the instance', async () => {
  const calls = [];
  const client = {
    stopInstance: async () => { calls.push('stop'); },
    restoreSnapshot: async (name, snap) => { calls.push(`restore ${name} ${snap}`); },
    deleteInstance: async () => { calls.push('DELETE — must not be called'); },
  };
  await restoreSnapshot({ client, instance: 'web-01', snapshotName: 'snap-1' });
  assert.deepEqual(calls, ['stop', 'restore web-01 snap-1']);
});

test('restoreSnapshot tolerates an already-stopped instance', async () => {
  const client = {
    stopInstance: async () => { throw new Error('already stopped'); },
    restoreSnapshot: async () => {},
  };
  await restoreSnapshot({ client, instance: 'web-01', snapshotName: 'snap-1' }); // must not throw
});

test('pruneSnapshotRetention is a no-op returning [] when retention is unset', async () => {
  const client = { listSnapshots: async () => { throw new Error('must not be called'); } };
  assert.deepEqual(await pruneSnapshotRetention({ client, instance: 'web-01', retention: null }), []);
  assert.deepEqual(await pruneSnapshotRetention({ client, instance: 'web-01', retention: { keepLast: 0, keepDays: 0 } }), []);
});

test('pruneSnapshotRetention lists, prunes by keepLast, and deletes the pruned snapshots', async () => {
  const deleted = [];
  const client = {
    listSnapshots: async () => [
      { name: 'snap-a', created_at: '2026-01-01T00:00:00Z' },
      { name: 'snap-b', created_at: '2026-01-02T00:00:00Z' },
    ],
    deleteSnapshot: async (name, snap) => { deleted.push(`${name}/${snap}`); },
  };
  const pruned = await pruneSnapshotRetention({ client, instance: 'web-01', retention: { keepLast: 1 } });
  assert.deepEqual(pruned, ['snap-a']);
  assert.deepEqual(deleted, ['web-01/snap-a']);
});
