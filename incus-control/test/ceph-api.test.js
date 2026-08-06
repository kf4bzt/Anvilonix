import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

async function seededApp({ cephClientFactory, users } = {}) {
  const { app } = await makeApp({ users, cephClientFactory });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  return { app, serverId: srv.body.id, ad };
}

test('GET ceph/health returns configured:false when the server has no Ceph fields set', async () => {
  const { serverId, ad } = await seededApp();
  const res = await ad.get(`/api/servers/${serverId}/ceph/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { configured: false });
});

test('GET ceph/health normalizes health + osd + pool data when reachable', async () => {
  const cephClientFactory = () => ({
    getHealth: async () => ({ status: 'HEALTH_WARN', checks: { OSD_DOWN: { severity: 'HEALTH_WARN', summary: { message: '1 osd down' } } } }),
    getOsdStatus: async () => [{ id: 0, up: true, in: true }, { id: 1, up: false, in: true }],
    getPools: async () => [{ pool_name: 'rbd', pg_num: 32, stats: { bytes_used: 1024, max_avail: 4096 } }],
  });
  const { serverId, ad } = await seededApp({ cephClientFactory });
  await ad.put(`/api/servers/${serverId}`).send({ cephUrl: 'https://x:8003', cephFingerprint: 'ff', cephApiUser: 'admin', cephApiKey: 'k' });
  const res = await ad.get(`/api/servers/${serverId}/ceph/health`);
  assert.equal(res.status, 200);
  assert.equal(res.body.configured, true);
  assert.equal(res.body.reachable, true);
  assert.equal(res.body.overallStatus, 'HEALTH_WARN');
  assert.deepEqual(res.body.checks, [{ code: 'OSD_DOWN', severity: 'HEALTH_WARN', message: '1 osd down' }]);
  assert.deepEqual(res.body.osds, { up: 1, in: 2, total: 2 });
  assert.deepEqual(res.body.pools, [{ name: 'rbd', pgNum: 32, usedBytes: 1024, totalBytes: 4096 }]);
});

test('GET ceph/health returns reachable:false when the Ceph client throws', async () => {
  const cephClientFactory = () => ({
    getHealth: async () => { throw new Error('cannot reach Ceph endpoint: connect ECONNREFUSED'); },
    getOsdStatus: async () => [],
    getPools: async () => [],
  });
  const { serverId, ad } = await seededApp({ cephClientFactory });
  await ad.put(`/api/servers/${serverId}`).send({ cephUrl: 'https://x:8003', cephFingerprint: 'ff', cephApiUser: 'admin', cephApiKey: 'k' });
  const res = await ad.get(`/api/servers/${serverId}/ceph/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { configured: true, reachable: false, error: 'cannot reach Ceph endpoint: connect ECONNREFUSED' });
});

test('GET ceph/health is readable by every authenticated role, not just admin', async () => {
  const { app, serverId } = await seededApp({ users: [{ username: 'val', role: 'viewer' }] });
  const val = await loggedInAgent(app, 'pw', 'val');
  const res = await val.get(`/api/servers/${serverId}/ceph/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { configured: false });
});
