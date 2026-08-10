import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /api/updates is readable by any authenticated role (no secrets in this payload)', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const admin = await loggedInAgent(app);
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const a = await admin.get('/api/updates');
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, { latestIncusVersion: null, daemon: {}, images: {}, guestUpdates: {} });
  const v = await viewer.get('/api/updates');
  assert.equal(v.status, 200);
});

test('POST /api/updates/rescan triggers a fresh scan and returns the updated snapshot; operator-gated', async () => {
  const client = {
    serverInfo: async () => ({ environment: { server_version: '7.3.0' } }),
    getCluster: async () => ({ enabled: false }),
    listInstances: async () => [],
  };
  const { app } = await makeApp({
    users: [{ username: 'val', role: 'viewer' }, { username: 'op', role: 'operator' }],
    clientFactory: async () => client,
    fetchLatestIncusVersion: async () => ({ version: '7.3.0', checkedAt: new Date().toISOString() }),
  });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'c', apiUrl: 'https://a:8443', fingerprint: 'aa' });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await viewer.post('/api/updates/rescan')).status, 403);
  const op = await loggedInAgent(app, 'pw', 'op');
  const res = await op.post('/api/updates/rescan');
  assert.equal(res.status, 200);
  assert.equal(res.body.daemon[srv.body.id].version, '7.3.0');
  assert.equal(res.body.daemon[srv.body.id].outdated, false);
  const after = await admin.get('/api/updates');
  assert.equal(after.body.daemon[srv.body.id].version, '7.3.0');
});
