import test from 'node:test';
import assert from 'node:assert/strict';
import { performSnapshot, restoreSnapshot, pruneSnapshotRetention, listSnapshots } from '../lib/dockerSnapshot.js';

test('performSnapshot commits the container to a repo tagged for this instance', async () => {
  const calls = [];
  const client = { commitContainer: async (name, repo, tag) => { calls.push({ name, repo, tag }); } };
  const result = await performSnapshot({ client, instance: 'web-01' });
  assert.match(result.name, /^snap-\d{8}-\d{6}$/);
  assert.equal(calls[0].name, 'web-01');
  assert.equal(calls[0].repo, 'anvilonix-snap-web-01');
  assert.equal(calls[0].tag, result.name);
});

test('listSnapshots filters images to this instance\'s repo, deriving name/createdAt from the tag', async () => {
  const client = {
    listImages: async () => [
      { Id: 'sha1', RepoTags: ['anvilonix-snap-web-01:snap-20260101-000000'], Created: 1735689600 },
      { Id: 'sha2', RepoTags: ['anvilonix-snap-db-01:snap-20260101-000000'] }, // a different instance's snapshot
      { Id: 'sha3', RepoTags: ['nginx:latest'] }, // unrelated image
    ],
  };
  const snaps = await listSnapshots({ client, instance: 'web-01' });
  assert.deepEqual(snaps.map((s) => s.name), ['snap-20260101-000000']);
  assert.equal(snaps[0].id, 'sha1');
  assert.equal(snaps[0].createdAt, '2026-01-01T00:00:00.000Z');
});

test('restoreSnapshot stops+removes the existing container, recreates from the committed image, starts', async () => {
  const calls = [];
  const client = {
    inspectContainer: async () => { calls.push('inspect'); return { Config: { Env: ['A=1'] }, HostConfig: { Binds: [] } }; },
    stopContainer: async () => { calls.push('stop'); },
    removeContainer: async () => { calls.push('remove'); },
    createContainer: async (name, body) => { calls.push(`create ${name} ${body.Image}`); return { Id: 'new-id' }; },
    startContainer: async (name) => { calls.push(`start ${name}`); },
  };
  await restoreSnapshot({ client, instance: 'web-01', snapshotName: 'snap-1' });
  assert.deepEqual(calls, ['inspect', 'stop', 'remove', 'create web-01 anvilonix-snap-web-01:snap-1', 'start web-01']);
});

test('restoreSnapshot when no existing container: skips stop/remove', async () => {
  const calls = [];
  const client = {
    inspectContainer: async () => { const e = new Error('no such container'); e.statusCode = 404; throw e; },
    createContainer: async (name, body) => { calls.push(`create ${name} ${body.Image}`); return { Id: 'new-id' }; },
    startContainer: async (name) => { calls.push(`start ${name}`); },
  };
  await restoreSnapshot({ client, instance: 'web-01', snapshotName: 'snap-1' });
  assert.deepEqual(calls, ['create web-01 anvilonix-snap-web-01:snap-1', 'start web-01']);
});

test('pruneSnapshotRetention is a no-op returning [] when retention is unset', async () => {
  const client = { listImages: async () => { throw new Error('must not be called'); } };
  assert.deepEqual(await pruneSnapshotRetention({ client, instance: 'web-01', retention: null }), []);
});

test('pruneSnapshotRetention lists, prunes by keepLast, and removes the pruned images', async () => {
  const removed = [];
  const client = {
    listImages: async () => [
      { Id: 'sha-a', RepoTags: ['anvilonix-snap-web-01:snap-20260101-000000'] },
      { Id: 'sha-b', RepoTags: ['anvilonix-snap-web-01:snap-20260102-000000'] },
    ],
    removeImage: async (id) => { removed.push(id); },
  };
  const pruned = await pruneSnapshotRetention({ client, instance: 'web-01', retention: { keepLast: 1 } });
  assert.deepEqual(pruned, ['snap-20260101-000000']);
  assert.deepEqual(removed, ['sha-a']);
});
