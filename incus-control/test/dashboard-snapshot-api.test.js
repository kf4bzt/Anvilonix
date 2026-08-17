import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, loggedInAgent } from './_agent.js';

function dashboardClientFactory() {
  const client = {
    listInstances: async () => [],
    getResources: async () => ({ cpu: { total: 8 }, memory: { used: 1024, total: 4096 } }),
    listStoragePools: async () => [],
    listNetworks: async () => [{ name: 'br0' }],
    listProfiles: async () => [{ name: 'default' }],
    listImages: async () => [{ fingerprint: 'abc123' }],
    getCluster: async () => ({ enabled: false }),
  };
  return async () => client;
}

async function seededDashboard() {
  const { app } = await makeApp({ clientFactory: dashboardClientFactory() });
  const admin = await loggedInAgent(app);
  const created = await admin.post('/api/servers').send({
    name: 'private-lab',
    apiUrl: 'https://10.20.30.40:8443',
    fingerprint: 'aa',
  });
  return { app, admin, serverId: created.body.id };
}

test('dashboard snapshot requires authentication and returns 404 for an unknown server', async () => {
  const { app, admin } = await seededDashboard();

  assert.equal((await request(app).get('/api/servers/missing/dashboard-snapshot')).status, 401);
  assert.equal((await admin.get('/api/servers/missing/dashboard-snapshot')).status, 404);
});

test('dashboard snapshot returns the assembled envelope and numeric cache timing metadata', async () => {
  const { admin, serverId } = await seededDashboard();

  const response = await admin.get(`/api/servers/${serverId}/dashboard-snapshot`);

  assert.equal(response.status, 200);
  assert.equal(typeof response.body.generatedAt, 'string');
  assert.deepEqual(response.body.instances, []);
  assert.deepEqual(response.body.resources, { networks: 1, pools: 0, profiles: 1, localImages: 1 });
  assert.deepEqual(response.body.recovery, {});

  const timing = response.headers['server-timing'];
  const match = /^dashboard;dur=(\d+(?:\.\d+)?), cache;desc="(hit|coalesced|generated)"$/.exec(timing);
  assert.ok(match, `unexpected Server-Timing header: ${timing}`);
  assert.equal(Number.isFinite(Number(match[1])), true);
  assert.equal(match[2], 'generated');
  assert.equal(timing.includes(serverId), false);
  assert.equal(timing.includes('private-lab'), false);
  assert.equal(timing.includes('10.20.30.40'), false);
});

test('dashboard snapshot refresh requests force cache regeneration', async () => {
  const { app, admin, serverId } = await seededDashboard();
  const cache = app.locals.dashboardSnapshotCache;
  assert.ok(cache);
  const realGet = cache.get.bind(cache);
  const calls = [];
  cache.get = async (id, options) => {
    calls.push([id, options]);
    return realGet(id, options);
  };

  const response = await admin.get(`/api/servers/${serverId}/dashboard-snapshot?refresh=1`);

  assert.equal(response.status, 200);
  assert.deepEqual(calls, [[serverId, { force: true }]]);
  assert.match(response.headers['server-timing'], /cache;desc="generated"/);
});
