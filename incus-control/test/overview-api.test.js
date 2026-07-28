import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

// clientFactory: the 'bad' server's client throws on connect → reachable:false.
function factory() {
  return async (server) => {
    if (server.name === 'bad') throw new Error('unreachable');
    return {
      listInstances: async () => [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {} }],
      getResources: async () => ({ cpu: { total: 8 }, memory: { used: 2, total: 16 } }),
      listStoragePools: async () => [],
      storagePoolResources: async () => ({}),
      listSnapshots: async () => [],
    };
  };
}

async function seeded(users) {
  const { app } = await makeApp({ users, clientFactory: factory() });
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'good', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await admin.post('/api/servers').send({ name: 'bad', apiUrl: 'https://y:8443', fingerprint: 'bb' });
  return app;
}

test('overview isolates unreachable servers and sums reachable totals', async () => {
  const app = await seeded([]);
  const admin = await loggedInAgent(app);
  const res = await admin.get('/api/overview');
  assert.equal(res.status, 200);
  assert.equal(res.body.totals.servers, 2);
  assert.equal(res.body.totals.instances, 1);
  assert.equal(res.body.totals.running, 1);
  const good = res.body.servers.find((s) => s.name === 'good');
  const bad = res.body.servers.find((s) => s.name === 'bad');
  assert.equal(good.reachable, true);
  assert.equal(good.instances.total, 1);
  assert.equal(bad.reachable, false);
});

test('viewer can read the overview', async () => {
  const app = await seeded([{ username: 'val', role: 'viewer' }]);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.get('/api/overview')).status, 200);
});
