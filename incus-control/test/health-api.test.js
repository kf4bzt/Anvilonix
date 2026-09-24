import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const client = {
    getResources: async () => ({ cpu: { total: 12 }, memory: { used: 1000, total: 4000 } }),
    listStoragePools: async () => [{ name: 'default', driver: 'btrfs' }],
    storagePoolResources: async () => ({ space: { used: 500, total: 2000 } }),
    listNetworks: async () => [{ name: 'br0', type: 'bridge', managed: true }],
    listProfiles: async () => [{ name: 'default', used_by: ['/1.0/instances/a'] }],
  };
  return async () => client;
}

async function seeded() {
  const { app } = await makeApp({ clientFactory: fakeFactory() });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, serverId: srv.body.id };
}

test('GET health returns cpu/memory + assembled pools', async () => {
  const { app, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  const res = await ad.get(`/api/servers/${serverId}/health`);
  assert.equal(res.status, 200);
  assert.equal(res.body.cpuThreads, 12);
  assert.equal(res.body.memoryUsed, 1000);
  assert.deepEqual(res.body.pools, [{ name: 'default', driver: 'btrfs', status: 'Unknown', used: 500, total: 2000 }]);
});

test('GET resources returns networks + pools + profiles', async () => {
  const { app, serverId } = await seeded();
  const ad = await loggedInAgent(app);
  const res = await ad.get(`/api/servers/${serverId}/resources`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.networks, [{ name: 'br0', type: 'bridge', managed: true, description: '' }]);
  assert.deepEqual(res.body.pools, [{ name: 'default', driver: 'btrfs', status: 'Unknown', used: 500, total: 2000 }]);
  assert.deepEqual(res.body.profiles, [{ name: 'default', description: '', usedBy: 1 }]);
});

test('unknown server → 404', async () => {
  const { app } = await seeded();
  const ad = await loggedInAgent(app);
  assert.equal((await ad.get('/api/servers/nope/health')).status, 404);
  assert.equal((await ad.get('/api/servers/nope/resources')).status, 404);
});
