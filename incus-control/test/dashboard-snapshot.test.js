import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDashboardSnapshot } from '../lib/dashboardSnapshot.js';

function rawInstance(name) {
  return {
    name,
    status: 'Running',
    type: 'container',
    config: {},
    state: { memory: { usage: 20 }, cpu: { usage: 10 } },
  };
}

function fakeDashboardClient({ failProfiles = false, failInstances = false, instances = [rawInstance('web'), rawInstance('db')] } = {}) {
  const calls = {
    listInstances: 0,
    getResources: 0,
    listStoragePools: 0,
    storagePoolResources: [],
    listNetworks: 0,
    listProfiles: 0,
    listImages: 0,
    listSnapshots: [],
  };
  const client = {
    listInstances: async () => {
      calls.listInstances += 1;
      if (failInstances) throw new Error('instances unavailable');
      return instances;
    },
    getResources: async () => {
      calls.getResources += 1;
      return { cpu: { total: 8 }, memory: { used: 100, total: 1000 } };
    },
    listStoragePools: async () => {
      calls.listStoragePools += 1;
      return [{ name: 'default', driver: 'zfs' }];
    },
    storagePoolResources: async (name) => {
      calls.storagePoolResources.push(name);
      return { space: { used: 50, total: 100 } };
    },
    listNetworks: async () => {
      calls.listNetworks += 1;
      return [{ name: 'incusbr0' }];
    },
    listProfiles: async () => {
      calls.listProfiles += 1;
      if (failProfiles) throw new Error('profiles unavailable');
      return [{ name: 'default' }, { name: 'web' }];
    },
    listImages: async () => {
      calls.listImages += 1;
      return [{ fingerprint: 'abc' }, { fingerprint: 'def' }];
    },
    listSnapshots: async (name) => {
      calls.listSnapshots.push(name);
      return [{ name: `${name}-snapshot`, created_at: '2026-08-17T06:00:00Z', stateful: false }];
    },
  };
  return { client, calls };
}

test('buildDashboardSnapshot fetches shared inputs once', async () => {
  const { client, calls } = fakeDashboardClient();
  const result = await buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
    guestUpdatesByInstance: {},
    clock: () => Date.parse('2026-08-17T12:00:00Z'),
  });

  assert.equal(calls.listInstances, 1);
  assert.equal(calls.getResources, 1);
  assert.equal(calls.listStoragePools, 1);
  assert.equal(calls.listNetworks, 1);
  assert.equal(calls.listProfiles, 1);
  assert.equal(calls.listImages, 1);
  assert.deepEqual(calls.storagePoolResources, ['default']);
  assert.deepEqual(calls.listSnapshots, ['web', 'db']);
  assert.equal(result.generatedAt, '2026-08-17T12:00:00.000Z');
  assert.deepEqual(result.instances.map((instance) => instance.name), ['web', 'db']);
  assert.deepEqual(result.health, {
    cpuThreads: 8,
    memoryUsed: 100,
    memoryTotal: 1000,
    pools: [{ name: 'default', driver: 'zfs', status: 'Unknown', used: 50, total: 100 }],
    version: '',
  });
  assert.deepEqual(result.resources, { networks: 1, pools: 1, profiles: 2, localImages: 2 });
  assert.deepEqual(Object.keys(result.recovery).sort(), ['db', 'web']);
  assert.deepEqual(result.recovery.web, {
    snapshots: [{ name: 'web-snapshot', createdAt: '2026-08-17T06:00:00Z', stateful: false, expiresAt: null }],
    schedule: { schedule: '', expiry: '', pattern: '' },
  });
  assert.equal(result.confidence.workloads.length, 2);
});

test('dashboard recovery matches the specialist snapshot schedule and metadata contract', async () => {
  const instance = rawInstance('web');
  instance.config = {
    'snapshots.schedule': '@daily',
    'snapshots.expiry': '4w',
    'snapshots.pattern': 'auto-%d',
  };
  const { client } = fakeDashboardClient({ instances: [instance] });
  client.listSnapshots = async () => [
    {
      name: 'baseline-web',
      created_at: '2026-08-17T06:00:00Z',
      expires_at: '0001-01-01T00:00:00Z',
      stateful: false,
    },
  ];
  const metadataCalls = [];

  const result = await buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
    getRecoveryMetadata: async (serverId, instanceName) => {
      metadataCalls.push([serverId, instanceName]);
      return {
        'baseline-web': {
          purpose: 'baseline',
          label: 'Known good',
          notes: 'Before rollout',
          milestone: true,
        },
      };
    },
  });

  assert.deepEqual(metadataCalls, [['s1', 'web']]);
  assert.deepEqual(result.recovery.web, {
    snapshots: [{
      name: 'baseline-web',
      createdAt: '2026-08-17T06:00:00Z',
      stateful: false,
      expiresAt: null,
      metadata: {
        purpose: 'baseline',
        label: 'Known good',
        notes: 'Before rollout',
        milestone: true,
      },
    }],
    schedule: { schedule: '@daily', expiry: '4w', pattern: 'auto-%d' },
  });
});

test('buildDashboardSnapshot fetches Incus server info once and includes the health endpoint version', async () => {
  const { client } = fakeDashboardClient();
  let serverInfoCalls = 0;
  client.serverInfo = async () => {
    serverInfoCalls += 1;
    return { environment: { server_version: '6.7' } };
  };

  const result = await buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
  });

  assert.equal(serverInfoCalls, 1);
  assert.equal(result.health.version, '6.7');
});

test('buildDashboardSnapshot degrades failed Incus server info to an empty version', async () => {
  const { client } = fakeDashboardClient();
  client.serverInfo = async () => { throw new Error('server info unavailable'); };

  const result = await buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
  });

  assert.equal(result.health.version, '');
  assert.equal(result.instances.length, 2);
});

test('buildDashboardSnapshot degrades empty Incus server info to an empty version', async () => {
  const { client } = fakeDashboardClient();
  client.serverInfo = async () => null;

  const result = await buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
  });

  assert.equal(result.health.version, '');
});

test('buildDashboardSnapshot degrades optional resources without discarding the snapshot', async () => {
  const { client } = fakeDashboardClient({ failProfiles: true });
  const result = await buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
  });

  assert.equal(result.resources.profiles, 0);
  assert.equal(result.instances.length, 2);
});

test('buildDashboardSnapshot rejects when the essential instance list is unavailable', async () => {
  const { client } = fakeDashboardClient({ failInstances: true });
  await assert.rejects(
    buildDashboardSnapshot({ client, server: { id: 's1', name: 'lab' } }),
    /instances unavailable/,
  );
});

test('buildDashboardSnapshot caps concurrent snapshot and metadata reads at four', async () => {
  const instances = Array.from({ length: 5 }, (_, index) => rawInstance(`workload-${index}`));
  const { client } = fakeDashboardClient({ instances });
  let active = 0;
  let maximumActive = 0;
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  client.listSnapshots = async (name) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await wait;
    active -= 1;
    return [{ name, created_at: '2026-08-17T06:00:00Z' }];
  };

  const snapshot = buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
    snapshotConcurrency: 100,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(maximumActive, 4);
  release();
  await snapshot;
});

test('buildDashboardSnapshot clamps non-positive snapshot concurrency to one worker', async () => {
  const instances = Array.from({ length: 2 }, (_, index) => rawInstance(`workload-${index}`));
  const { client } = fakeDashboardClient({ instances });
  let active = 0;
  let maximumActive = 0;
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  client.listSnapshots = async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await wait;
    active -= 1;
    return [];
  };

  const snapshot = buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
    snapshotConcurrency: 0,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(maximumActive, 1);
  release();
  await snapshot;
});

test('buildDashboardSnapshot skips per-instance recovery reads when includeRecovery is false', async () => {
  const { client, calls } = fakeDashboardClient();
  const result = await buildDashboardSnapshot({
    client,
    server: { id: 's1', name: 'lab' },
    includeRecovery: false,
  });
  assert.equal(calls.listSnapshots.length, 0);
  assert.deepEqual(result.recovery, {});
  assert.equal(result.instances.length, 2);
});
