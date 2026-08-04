import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeServer, evaluateServerConfidence } from '../lib/overview.js';

function fakeClient({ instances = [], resources = {}, pools = [], poolSpace = {}, snapshots = [] } = {}) {
  return {
    listInstances: async () => instances,
    getResources: async () => resources,
    listStoragePools: async () => pools,
    storagePoolResources: async () => poolSpace,
    listSnapshots: async () => snapshots,
  };
}

test('summarizeServer aggregates counts, cpu/mem, worst pool, confidence', async () => {
  const client = fakeClient({
    instances: [
      { name: 'a', status: 'Running', type: 'container', config: {}, state: {} },
      { name: 'b', status: 'Stopped', type: 'container', config: {}, state: {} },
    ],
    resources: { cpu: { total: 12 }, memory: { used: 4, total: 10 } },
    pools: [{ name: 'default', driver: 'btrfs' }],
    poolSpace: { space: { used: 63, total: 100 } },
  });
  const s = await summarizeServer(client, 'srv');
  assert.equal(s.reachable, true);
  assert.deepEqual(s.instances, { total: 2, running: 1 });
  assert.equal(s.cpuThreads, 12);
  assert.equal(s.memoryUsed, 4);
  assert.equal(s.memoryTotal, 10);
  assert.equal(s.worstPoolPct, 63);
  assert.equal(typeof s.confidence.score, 'number');
  assert.equal(typeof s.confidence.label, 'string');
});

test('summarizeServer worstPoolPct is null with no pools', async () => {
  const client = fakeClient({ instances: [], resources: { cpu: { total: 4 }, memory: { used: 1, total: 8 } }, pools: [] });
  const s = await summarizeServer(client, 'srv');
  assert.equal(s.worstPoolPct, null);
  assert.deepEqual(s.instances, { total: 0, running: 0 });
});

test('evaluateServerConfidence returns infrastructure + workloads', async () => {
  const client = fakeClient({ instances: [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {} }] });
  const r = await evaluateServerConfidence(client, 'srv');
  assert.ok(r.infrastructure && typeof r.infrastructure.score === 'number');
  assert.equal(r.workloads.length, 1);
});

test('summarizeServer threads guestUpdatesByInstance into the maintenance factor, matching evaluateServerConfidence/confidence route behavior', async () => {
  const instances = [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {}, ipv4: '10.0.0.2' }];
  const resources = { cpu: { total: 4 }, memory: { used: 1, total: 8 } };
  const client = fakeClient({ instances, resources });

  const withoutData = await summarizeServer(client, 'srv');
  const withPending = await summarizeServer(client, 'srv', { a: { available: true, pending: 29, os: 'apt' } });

  // Same instance, same everything else — only the guest-update data differs — so the
  // fleet-overview confidence score must move, exactly like routes/confidence.js's own
  // per-server score does when guest-update data is supplied.
  assert.notEqual(withPending.confidence.score, withoutData.confidence.score);
});
