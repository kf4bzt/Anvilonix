import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

test('Incus: create -> list -> restore (in place) -> delete a snapshot', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-snap-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const fakeIncusClientFactory = () => ({
    createSnapshot: async (name, spec) => { calls.push(`create ${name} ${spec.name}`); },
    listSnapshots: async () => [{ name: 'snap-1', created_at: '2026-09-04T00:00:00Z' }],
    stopInstance: async () => { calls.push('stop'); },
    restoreSnapshot: async (name, snap) => { calls.push(`restore ${name} ${snap}`); },
    deleteSnapshot: async (name, snap) => { calls.push(`delete ${name} ${snap}`); },
  });
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), snapshotStorePath: join(dir, 'snapshots.json'),
    anvilonixSecret: 'x', incusClientFactory: fakeIncusClientFactory,
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/snapshots`);
  assert.equal(created.status, 200);
  assert.match(created.body.name, /^snap-/);

  const listed = await agent.get(`/api/sources/${src.id}/instances/web-01/snapshots`);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.snapshots.map((s) => s.name), ['snap-1']);

  const restored = await agent.post(`/api/sources/${src.id}/instances/web-01/snapshots/snap-1/restore`);
  assert.equal(restored.status, 200);
  assert.ok(calls.includes('restore web-01 snap-1'));

  const deleted = await agent.delete(`/api/sources/${src.id}/instances/web-01/snapshots/snap-1`);
  assert.equal(deleted.status, 200);
  assert.ok(calls.includes('delete web-01 snap-1'));
});

test('Docker: create -> list -> restore -> delete a snapshot', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-snap-droute-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const images = [];
  const fakeDockerClientFactory = () => ({
    commitContainer: async (name, repo, tag) => { images.push({ Id: `sha-${tag}`, RepoTags: [`${repo}:${tag}`] }); },
    listImages: async () => images,
    inspectContainer: async () => ({ Config: {}, HostConfig: {} }),
    stopContainer: async () => {},
    removeContainer: async () => {},
    createContainer: async () => ({ Id: 'new-id' }),
    startContainer: async () => {},
    removeImage: async (id) => { const i = images.findIndex((img) => img.Id === id); if (i >= 0) images.splice(i, 1); },
  });
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), snapshotStorePath: join(dir, 'snapshots.json'),
    anvilonixSecret: 'x', dockerClientFactory: fakeDockerClientFactory,
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'dock-01', type: 'docker', host: 'dockerhost', clientCert: 'c', clientKey: 'k' })).body.source;

  const created = await agent.post(`/api/sources/${src.id}/instances/web-01/snapshots`);
  assert.equal(created.status, 200);
  const name = created.body.name;

  const listed = await agent.get(`/api/sources/${src.id}/instances/web-01/snapshots`);
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.snapshots.map((s) => s.name), [name]);

  const restored = await agent.post(`/api/sources/${src.id}/instances/web-01/snapshots/${name}/restore`);
  assert.equal(restored.status, 200);

  const deleted = await agent.delete(`/api/sources/${src.id}/instances/web-01/snapshots/${name}`);
  assert.equal(deleted.status, 200);
  assert.equal((await agent.get(`/api/sources/${src.id}/instances/web-01/snapshots`)).body.snapshots.length, 0);
});

test('a viewer can list but not create/delete/restore', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-snap-route2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), snapshotStorePath: join(dir, 'snapshots.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({ listSnapshots: async () => [] }),
    users: [{ username: 'val', role: 'viewer' }],
  });
  const admin = await loggedInAgent(app);
  const src = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.get(`/api/sources/${src.id}/instances/web-01/snapshots`)).status, 200);
  assert.equal((await viewer.post(`/api/sources/${src.id}/instances/web-01/snapshots`)).status, 403);
  assert.equal((await viewer.delete(`/api/sources/${src.id}/instances/web-01/snapshots/snap-1`)).status, 403);
  assert.equal((await viewer.post(`/api/sources/${src.id}/instances/web-01/snapshots/snap-1/restore`)).status, 403);
});

test('rejects a snapshot name that fails validation before touching the client', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-snap-route3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), snapshotStorePath: join(dir, 'snapshots.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({}),
  });
  const agent = await loggedInAgent(app);
  const src = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  assert.equal((await agent.delete(`/api/sources/${src.id}/instances/web-01/snapshots/${encodeURIComponent('../etc')}`)).status, 400);
  assert.equal((await agent.post(`/api/sources/${src.id}/instances/web-01/snapshots/${encodeURIComponent('../etc')}/restore`)).status, 400);
});

test('operating against an unknown source 404s', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-snap-route4-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), snapshotStorePath: join(dir, 'snapshots.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({}),
  });
  const agent = await loggedInAgent(app);
  assert.equal((await agent.get('/api/sources/nope/instances/web-01/snapshots')).status, 404);
});

test('GET/PUT snapshot-schedule round-trips; only operator+ can set it', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-snap-sched-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), snapshotStorePath: join(dir, 'snapshots.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({}), users: [{ username: 'val', role: 'viewer' }],
  });
  const admin = await loggedInAgent(app);
  const src = (await admin.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;

  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.put(`/api/sources/${src.id}/instances/web-01/snapshot-schedule`).send({ enabled: true, kind: 'hourly' })).status, 403);

  const put = await admin.put(`/api/sources/${src.id}/instances/web-01/snapshot-schedule`).send({ enabled: true, kind: 'hourly', keepLast: 24 });
  assert.equal(put.status, 200);
  assert.equal(put.body.schedule.kind, 'hourly');
  assert.ok(put.body.schedule.nextDueAt);

  const got = await viewer.get(`/api/sources/${src.id}/instances/web-01/snapshot-schedule`);
  assert.equal(got.body.schedule.retention.keepLast, 24);
});

test('GET /api/snapshot-runs returns recorded runs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-snap-runs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app, appLocals } = await makeApp({
    sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), snapshotStorePath: join(dir, 'snapshots.json'),
    anvilonixSecret: 'x', incusClientFactory: () => ({}),
  });
  const agent = await loggedInAgent(app);
  await appLocals.snapshotStore.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'success', name: 'snap-20260904-000000' });
  await appLocals.snapshotStore.recordRun({ sourceId: 'src-1', instance: 'web-01', status: 'failed', error: 'boom' });
  const res = await agent.get('/api/snapshot-runs');
  assert.equal(res.status, 200);
  assert.equal(res.body.runs.length, 2);
});
