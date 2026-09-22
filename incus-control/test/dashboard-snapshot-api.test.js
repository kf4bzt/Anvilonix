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

test('instance-scoped dashboard snapshot returns instances without reading recovery points', async () => {
  let snapshotCalls = 0;
  const client = {
    listInstances: async () => [{ name: 'web', status: 'Running', type: 'container', config: {}, state: {} }],
    getResources: async () => ({ cpu: { total: 4 }, memory: { used: 1, total: 4 } }),
    listStoragePools: async () => [],
    listNetworks: async () => [],
    listProfiles: async () => [],
    listImages: async () => [],
    getCluster: async () => ({ enabled: false }),
    serverInfo: async () => ({ environment: { server_version: '6.0' } }),
    listSnapshots: async () => { snapshotCalls += 1; return []; },
  };
  const { app } = await makeApp({ clientFactory: async () => client });
  const admin = await loggedInAgent(app);
  const created = await admin.post('/api/servers').send({ name: 'lab', apiUrl: 'https://10.0.0.8:8443', fingerprint: 'bb' });
  const response = await admin.get(`/api/servers/${created.body.id}/dashboard-snapshot?scope=instances`);
  assert.equal(response.status, 200);
  assert.equal(response.body.instances[0].name, 'web');
  assert.deepEqual(response.body.recovery, {});
  assert.equal(snapshotCalls, 0);
  assert.match(response.headers['server-timing'], /cache;desc="bypass"/);
});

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

test('dashboard recovery matches the specialist snapshot endpoint schedule and metadata', async () => {
  const client = {
    listInstances: async () => [{
      name: 'web',
      status: 'Running',
      type: 'container',
      config: {
        'snapshots.schedule': '@daily',
        'snapshots.expiry': '4w',
        'snapshots.pattern': 'auto-%d',
      },
      state: {},
    }],
    getInstance: async () => ({
      config: {
        'snapshots.schedule': '@daily',
        'snapshots.expiry': '4w',
        'snapshots.pattern': 'auto-%d',
      },
    }),
    listSnapshots: async () => [{
      name: 'baseline-web',
      created_at: '2026-08-17T06:00:00Z',
      expires_at: '0001-01-01T00:00:00Z',
      stateful: false,
    }],
    getResources: async () => ({}),
    listStoragePools: async () => [],
    listNetworks: async () => [],
    listProfiles: async () => [],
    listImages: async () => [],
    getCluster: async () => ({ enabled: false }),
    serverInfo: async () => ({ environment: {} }),
  };
  const { app } = await makeApp({ clientFactory: async () => client });
  const admin = await loggedInAgent(app);
  const created = await admin.post('/api/servers').send({
    name: 'private-lab',
    apiUrl: 'https://10.20.30.40:8443',
    fingerprint: 'aa',
  });
  const metadata = {
    purpose: 'baseline',
    label: 'Known good',
    notes: 'Before rollout',
    milestone: true,
  };
  app.locals.recoveryMetadataStore.list = async () => ({ 'baseline-web': metadata });

  const specialist = await admin.get(`/api/servers/${created.body.id}/instances/web/snapshots`);
  const dashboard = await admin.get(`/api/servers/${created.body.id}/dashboard-snapshot?refresh=1`);

  assert.equal(specialist.status, 200);
  assert.equal(dashboard.status, 200);
  assert.deepEqual(dashboard.body.recovery.web, specialist.body);
});
