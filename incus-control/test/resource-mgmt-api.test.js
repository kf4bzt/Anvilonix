import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const calls = [];
  const rec = (name) => async (...a) => { calls.push([name, ...a]); return {}; };
  const client = {
    createProfile: rec('createProfile'), getProfile: async (n) => ({ name: n, config: {}, devices: {} }), updateProfile: rec('updateProfile'), deleteProfile: rec('deleteProfile'),
    createNetwork: rec('createNetwork'), getNetwork: async (n) => ({ name: n }), updateNetwork: rec('updateNetwork'), deleteNetwork: rec('deleteNetwork'),
    createStoragePool: rec('createStoragePool'), getStoragePool: async (n) => ({ name: n }), updateStoragePool: rec('updateStoragePool'), deleteStoragePool: rec('deleteStoragePool'),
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

test('admin CRUD profiles; name required; get-one is admin-only', async () => {
  const { app, factory, serverId } = await seeded([{ username: 'val', role: 'viewer' }]);
  const ad = await loggedInAgent(app);
  assert.equal((await ad.post(`/api/servers/${serverId}/profiles`).send({ config: {} })).status, 400);
  assert.equal((await ad.post(`/api/servers/${serverId}/profiles`).send({ name: 'p1', config: {} })).status, 201);
  assert.deepEqual(factory.calls.at(-1), ['createProfile', { name: 'p1', description: '', config: {}, devices: {} }]);
  assert.equal((await ad.put(`/api/servers/${serverId}/profiles/p1`).send({ description: 'x' })).status, 200);
  assert.deepEqual(factory.calls.at(-1), ['updateProfile', 'p1', { description: 'x', config: {}, devices: {} }]);
  assert.equal((await ad.delete(`/api/servers/${serverId}/profiles/p1`)).status, 200);
  assert.equal((await ad.get(`/api/servers/${serverId}/profiles/default`)).status, 200); // admin can read the raw object
  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.get(`/api/servers/${serverId}/profiles/default`)).status, 403); // viewer cannot (config may hold secrets)
});

test('viewer AND operator cannot mutate (admin only); unknown server 404', async () => {
  const { app, serverId } = await seeded([{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }]);
  for (const u of ['op', 'val']) {
    const ag = await loggedInAgent(app, 'pw', u);
    assert.equal((await ag.post(`/api/servers/${serverId}/networks`).send({ name: 'n' })).status, 403);
    assert.equal((await ag.put(`/api/servers/${serverId}/networks/n`).send({})).status, 403);
    assert.equal((await ag.delete(`/api/servers/${serverId}/storage-pools/x`)).status, 403);
  }
  const ad = await loggedInAgent(app);
  assert.equal((await ad.post(`/api/servers/nope/profiles`).send({ name: 'p' })).status, 404);
});

test('generic loop wires all three types', async () => {
  const { app, factory, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  await ad.post(`/api/servers/${serverId}/networks`).send({ name: 'n1', type: 'bridge' });
  assert.equal(factory.calls.at(-1)[0], 'createNetwork');
  await ad.post(`/api/servers/${serverId}/storage-pools`).send({ name: 's1', driver: 'dir' });
  assert.equal(factory.calls.at(-1)[0], 'createStoragePool');
});

test('successful resource creates, updates, and deletes invalidate the affected dashboard once', async () => {
  const { app, serverId } = await seeded();
  const invalidations = [];
  app.locals.dashboardSnapshotCache.invalidate = (id) => invalidations.push(id);
  const admin = await loggedInAgent(app);
  const base = `/api/servers/${serverId}`;

  assert.equal((await admin.post(`${base}/storage-pools`).send({ driver: 'dir', name: 'pool1' })).status, 201);
  assert.equal((await admin.put(`${base}/storage-pools/pool1`).send({ driver: 'dir' })).status, 200);
  assert.equal((await admin.delete(`${base}/storage-pools/pool1`)).status, 200);

  assert.equal((await admin.post(`${base}/networks`).send({ type: 'bridge', name: 'br1' })).status, 201);
  assert.equal((await admin.put(`${base}/networks/br1`).send({ type: 'bridge' })).status, 200);
  assert.equal((await admin.delete(`${base}/networks/br1`)).status, 200);

  assert.equal((await admin.post(`${base}/profiles`).send({ name: 'p1' })).status, 201);
  assert.equal((await admin.put(`${base}/profiles/p1`).send({ description: 'updated' })).status, 200);
  assert.equal((await admin.delete(`${base}/profiles/p1`)).status, 200);

  assert.deepEqual(invalidations, Array(9).fill(serverId));
});

test('resource reads, validation failures, and failed upstream writes do not invalidate the dashboard', async () => {
  const factory = async () => ({
    getProfile: async (name) => ({ name, config: {}, devices: {} }),
    createProfile: async () => {
      const error = new Error('profile rejected');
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
  const base = `/api/servers/${created.body.id}/profiles`;

  assert.equal((await admin.get(`${base}/default`)).status, 200);
  assert.equal((await admin.post(base).send({ name: 'bad name' })).status, 400);
  assert.equal((await admin.post(base).send({ name: 'p1' })).status, 502);
  assert.deepEqual(invalidations, []);
});
