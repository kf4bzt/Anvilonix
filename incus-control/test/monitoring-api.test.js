import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { monitoringRoutes } from '../routes/monitoring.js';
import { createServerStore } from '../lib/serverStore.js';

async function setup(client) {
  const dir = await mkdtemp(join(tmpdir(), 'mon-'));
  const serverStore = createServerStore(join(dir, 'servers.json'));
  const server = await serverStore.add({ name: 'primary', apiUrl: 'https://10.0.0.5:8443', fingerprint: 'ab:cd' });
  const app = express();
  app.use(monitoringRoutes({ getServerStore: () => serverStore, clientFactory: async () => client }));
  return { app, serverId: server.id };
}

test('returns processed stats and instance list for a valid server', async () => {
  const client = {
    listInstances: async () => [
      { name: 'app', status: 'Running', type: 'container', cpu: { used: 1 }, memory: { used: 2 }, disk: { used: 3 } },
      { name: 'vm', status: 'Stopped', type: 'virtual-machine' }
    ],
    getResources: async () => ({ memory: { total: 100, used: 40 }, disk: { total: 200, used: 80 }, cpu: { total: 8, used: 2 } }),
    listStoragePools: async () => [{ name: 'local', driver: 'zfs', space: { total: 500, used: 100 } }],
    listNetworks: async () => [{ name: 'br0', type: 'bridge', managed: true }],
    serverInfo: async () => ({ environment: { server_version: '7.4' } })
  };
  const { app, serverId } = await setup(client);

  const res = await request(app).get(`/api/servers/${serverId}/monitoring`).expect(200);
  assert.equal(res.body.stats.totalInstances, 2);
  assert.equal(res.body.stats.runningInstances, 1);
  assert.equal(res.body.stats.virtualMachines, 1);
  assert.equal(res.body.stats.usedMemory, 40);
  assert.equal(res.body.instances[0].name, 'app');
  assert.equal(res.body.pools[0].name, 'local');
  assert.equal(res.body.networks[0].name, 'br0');
  assert.equal(typeof res.body.timestamp, 'number');
});

test('returns 404 for an unknown server', async () => {
  const { app } = await setup({});
  await request(app).get('/api/servers/unknown/monitoring').expect(404, { error: 'unknown server' });
});

test('returns 500 with details when the upstream client call fails', async () => {
  const client = { listInstances: async () => { throw new Error('boom'); } };
  const { app, serverId } = await setup(client);
  const res = await request(app).get(`/api/servers/${serverId}/monitoring`).expect(500);
  assert.equal(res.body.error, 'Failed to fetch monitoring data');
  assert.equal(res.body.details, 'boom');
});

test('instance detail route returns 404 when the instance is missing', async () => {
  const client = { getInstance: async () => null };
  const { app, serverId } = await setup(client);
  await request(app)
    .get(`/api/servers/${serverId}/monitoring/instance/missing`)
    .expect(404, { error: 'Instance not found' });
});

test('instance logs route proxies the client response', async () => {
  const client = { getInstanceLogs: async () => 'log output' };
  const { app, serverId } = await setup(client);
  const res = await request(app).get(`/api/servers/${serverId}/monitoring/instance/app/logs`).expect(200);
  assert.equal(res.body.logs, 'log output');
});
