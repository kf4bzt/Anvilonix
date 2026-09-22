import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';
import { createUpdatesStore } from '../lib/updatesStore.js';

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

test('overview rolls up cluster membership per server and counts clustered servers in totals', async () => {
  const clientFactory = () => async (server) => {
    const base = {
      listInstances: async () => [],
      getResources: async (target) => (target ? {} : { cpu: { total: 4 }, memory: { used: 1, total: 8 } }),
      listStoragePools: async () => [],
      storagePoolResources: async () => ({}),
      listSnapshots: async () => [],
    };
    if (server.name === 'standalone') return base;
    return {
      ...base,
      getCluster: async () => ({ enabled: true }),
      listClusterMembers: async () => [{ server_name: 'node-a', status: 'Online' }, { server_name: 'node-b', status: 'Offline' }],
      getClusterMemberState: async (name) => (name === 'node-a' ? { sysinfo: { total_ram: 100, free_ram: 20 } } : null),
    };
  };
  const { app } = await makeApp({ clientFactory: clientFactory() });
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'standalone', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await admin.post('/api/servers').send({ name: 'clustered', apiUrl: 'https://y:8443', fingerprint: 'bb' });
  const res = await admin.get('/api/overview');
  assert.equal(res.status, 200);
  assert.equal(res.body.totals.clusters, 1);
  const standalone = res.body.servers.find((s) => s.name === 'standalone');
  const clustered = res.body.servers.find((s) => s.name === 'clustered');
  assert.deepEqual(standalone.cluster, { enabled: false });
  assert.deepEqual(clustered.cluster, {
    enabled: true, memberNames: ['node-a', 'node-b'], memberCount: 2, availableCount: 1, worstMemberMemoryPct: 80,
    cpuThreads: 0, memoryTotal: 100, memoryUsed: 80, storageTotal: 0, storageUsed: 0,
  });
});

test('overview totals sum fleetCapacity (cpuThreads/memory/storage) across reachable servers only', async () => {
  const clientFactory = () => async (server) => {
    if (server.name === 'bad') throw new Error('unreachable');
    return {
      listInstances: async () => [],
      getResources: async () => ({ cpu: { total: 8 }, memory: { used: 2, total: 16 } }),
      listStoragePools: async () => [{ name: 'default', driver: 'dir' }],
      storagePoolResources: async () => ({ space: { used: 5, total: 50 } }),
      listSnapshots: async () => [],
    };
  };
  const { app } = await makeApp({ clientFactory: clientFactory() });
  const admin = await loggedInAgent(app);
  await admin.post('/api/servers').send({ name: 'good-1', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  await admin.post('/api/servers').send({ name: 'good-2', apiUrl: 'https://y:8443', fingerprint: 'bb' });
  await admin.post('/api/servers').send({ name: 'bad', apiUrl: 'https://z:8443', fingerprint: 'cc' });
  const res = await admin.get('/api/overview');
  assert.equal(res.status, 200);
  // Two reachable standalone servers, each contributing the same fixture numbers; the
  // unreachable third server must contribute nothing.
  assert.equal(res.body.totals.cpuThreads, 16); // 8 + 8
  assert.equal(res.body.totals.memoryUsed, 4); // 2 + 2
  assert.equal(res.body.totals.memoryTotal, 32); // 16 + 16
  assert.equal(res.body.totals.storageUsed, 10); // 5 + 5
  assert.equal(res.body.totals.storageTotal, 100); // 50 + 50
});

test('overview totals include fleet-wide alerts, average confidence, and outdated-server counts', async () => {
  const { app, dir } = await makeApp({ clientFactory: factory() });
  const admin = await loggedInAgent(app);
  const goodId = (await admin.post('/api/servers').send({ name: 'good', apiUrl: 'https://x:8443', fingerprint: 'aa' })).body.id;
  const badId = (await admin.post('/api/servers').send({ name: 'bad', apiUrl: 'https://y:8443', fingerprint: 'bb' })).body.id;

  const alertsFile = {
    schemaVersion: 1,
    config: { rules: {}, webhook: null },
    active: {
      [`${goodId}:storage-pressure:default`]: { key: `${goodId}:storage-pressure:default`, rule: 'storage-pressure', serverId: goodId, subject: 'default', severity: 'critical', title: 'Storage pool default critical', message: 'x', state: 'active', firstSeen: '2026-08-01T00:00:00Z', lastSeen: '2026-08-14T00:00:00Z' },
      [`${badId}:server-unreachable:`]: { key: `${badId}:server-unreachable:`, rule: 'server-unreachable', serverId: badId, subject: '', severity: 'warning', title: 'bad is unreachable', message: 'x', state: 'active', firstSeen: '2026-08-01T00:00:00Z', lastSeen: '2026-08-14T00:00:00Z' },
    },
    history: [],
    evaluatorState: { seenRunning: [], lastRunCursor: null },
  };
  await writeFile(join(dir, 'alerts.json'), JSON.stringify(alertsFile, null, 2));

  const updatesStore = createUpdatesStore(join(dir, 'updates.json'));
  // 'bad' is unreachable in factory() — its outdated flag must not count toward outdatedServers.
  await updatesStore.saveDaemonScan({ [goodId]: { version: '7.0.1', outdated: true, mismatched: false }, [badId]: { version: '7.0.1', outdated: true, mismatched: false } });

  const res = await admin.get('/api/overview');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.totals.alerts, { total: 2, critical: 1, warning: 1 });
  assert.equal(res.body.totals.outdatedServers, 1);
  assert.equal(typeof res.body.totals.confidence.score, 'number');
  assert.equal(typeof res.body.totals.confidence.label, 'string');
});
