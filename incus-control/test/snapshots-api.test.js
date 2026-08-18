import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const calls = [];
  const client = {
    listSnapshots: async () => [{ name: 'snap0', created_at: '2026-07-23T20:00:00Z', stateful: false, expires_at: '0001-01-01T00:00:00Z' }],
    getInstance: async () => ({ config: { 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w' } }),
    createSnapshot: async (n, s, st) => { calls.push(['create', n, s, st]); return { status: 'Success' }; },
    deleteSnapshot: async (n, s) => { calls.push(['delete', n, s]); return { status: 'Success' }; },
    restoreSnapshot: async (n, s) => { calls.push(['restore', n, s]); return { status: 'Success' }; },
    patchInstance: async (n, p) => { calls.push(['patch', n, p]); return {}; },
  };
  const f = async () => client; f.calls = calls; return f;
}

async function seeded(users) {
  const factory = fakeFactory();
  const { app } = await makeApp({ users, clientFactory: factory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, factory, serverId: srv.body.id };
}

test('GET snapshots returns normalized list + schedule (any authed)', async () => {
  const { app, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.get(`/api/servers/${serverId}/instances/web/snapshots`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.snapshots[0], { name: 'snap0', createdAt: '2026-07-23T20:00:00Z', stateful: false, expiresAt: null });
  assert.deepEqual(res.body.schedule, { schedule: '@daily', expiry: '4w', pattern: '' });
});

test('operator can create/delete/restore/schedule; viewer 403; invalid name 400; unknown server 404', async () => {
  const { app, factory, serverId } = await seeded([{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }]);
  const op = await loggedInAgent(app, 'pw', 'op');

  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'bad name' })).status, 400);
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'snap1' })).status, 201);
  assert.deepEqual(factory.calls.at(-1), ['create', 'web', 'snap1', false]);
  assert.equal((await op.delete(`/api/servers/${serverId}/instances/web/snapshots/snap1`)).status, 200);
  assert.equal((await op.post(`/api/servers/${serverId}/instances/web/snapshots/snap1/restore`)).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['restore', 'web', 'snap1']);
  assert.equal((await op.put(`/api/servers/${serverId}/instances/web/snapshot-schedule`).send({ schedule: '@daily', expiry: '4w', pattern: 'auto-%d' })).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['patch', 'web', { config: { 'snapshots.schedule': '@daily', 'snapshots.expiry': '4w', 'snapshots.pattern': 'auto-%d' } }]);

  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'x' })).status, 403);
  assert.equal((await val.delete(`/api/servers/${serverId}/instances/web/snapshots/snap0`)).status, 403);
  assert.equal((await val.put(`/api/servers/${serverId}/instances/web/snapshot-schedule`).send({})).status, 403);

  assert.equal((await op.get(`/api/servers/nope/instances/web/snapshots`)).status, 404);
});

test('successful snapshot create, delete, restore, and schedule writes invalidate the affected dashboard once', async () => {
  const { app, serverId } = await seeded([{ username: 'op', role: 'operator' }]);
  const invalidations = [];
  app.locals.dashboardSnapshotCache.invalidate = (id) => invalidations.push(id);
  const op = await loggedInAgent(app, 'pw', 'op');
  const base = `/api/servers/${serverId}/instances/web`;

  assert.equal((await op.post(`${base}/snapshots`).send({ name: 'snap1' })).status, 201);
  assert.deepEqual(invalidations, [serverId]);
  assert.equal((await op.delete(`${base}/snapshots/snap1`)).status, 200);
  assert.deepEqual(invalidations, [serverId, serverId]);
  assert.equal((await op.post(`${base}/snapshots/snap1/restore`)).status, 200);
  assert.deepEqual(invalidations, [serverId, serverId, serverId]);
  assert.equal((await op.put(`${base}/snapshot-schedule`).send({ schedule: '@daily' })).status, 200);
  assert.deepEqual(invalidations, [serverId, serverId, serverId, serverId]);
});

test('snapshot reads, validation failures, and failed upstream writes do not invalidate the dashboard', async () => {
  const factory = async () => ({
    listSnapshots: async () => [],
    getInstance: async () => ({ config: {} }),
    createSnapshot: async () => {
      const error = new Error('snapshot rejected');
      error.statusCode = 502;
      error.expose = true;
      throw error;
    },
  });
  const { app } = await makeApp({ clientFactory: factory });
  const admin = await loggedInAgent(app);
  const created = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const invalidations = [];
  app.locals.dashboardSnapshotCache.invalidate = (id) => invalidations.push(id);
  const base = `/api/servers/${created.body.id}/instances/web/snapshots`;

  assert.equal((await admin.get(base)).status, 200);
  assert.equal((await admin.post(base).send({ name: 'bad name' })).status, 400);
  assert.equal((await admin.post(base).send({ name: 'snap1' })).status, 502);
  assert.deepEqual(invalidations, []);
});

test('snapshot persistence failure does not invalidate the dashboard', async () => {
  const { app, serverId } = await seeded();
  const invalidations = [];
  app.locals.dashboardSnapshotCache.invalidate = (id) => invalidations.push(id);
  app.locals.recoveryMetadataStore.set = async () => { throw new Error('metadata write failed'); };
  const admin = await loggedInAgent(app);

  assert.equal((await admin.post(`/api/servers/${serverId}/instances/web/snapshots`).send({ name: 'snap1' })).status, 500);
  assert.deepEqual(invalidations, []);
});
