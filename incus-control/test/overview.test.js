import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeServer, evaluateConfidenceFromInputs, evaluateServerConfidence } from '../lib/overview.js';

function fakeClient({ instances = [], resources = {}, pools = [], poolSpace = {}, snapshots = [], cluster = null } = {}) {
  const base = {
    listInstances: async () => instances,
    getResources: async () => resources,
    listStoragePools: async () => pools,
    storagePoolResources: async () => poolSpace,
    listSnapshots: async () => snapshots,
  };
  if (!cluster) return base; // omits getCluster entirely — summarizeCluster must tolerate that, not just a rejection
  return {
    ...base,
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => cluster.members,
    getClusterMemberState: async (name) => cluster.states[name] ?? null,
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

test('summarizeServer.cluster is {enabled:false} for a standalone server, even when the client has no getCluster at all', async () => {
  const client = fakeClient({ instances: [], resources: { cpu: { total: 4 }, memory: { used: 1, total: 8 } } });
  const s = await summarizeServer(client, 'srv');
  assert.deepEqual(s.cluster, { enabled: false });
});

test('summarizeServer.cluster rolls up member count, availability, and worst member memory pressure', async () => {
  const client = fakeClient({
    instances: [],
    resources: { cpu: { total: 4 }, memory: { used: 1, total: 8 } },
    cluster: {
      members: [
        { server_name: 'node-a', status: 'Online' },
        { server_name: 'node-b', status: 'Online' },
        { server_name: 'node-c', status: 'Offline' },
      ],
      states: {
        'node-a': { sysinfo: { total_ram: 100, free_ram: 10 } }, // 90% used
        'node-b': { sysinfo: { total_ram: 100, free_ram: 80 } }, // 20% used
        // node-c: no state (offline) — memoryTotal stays 0, excluded from the worst-pct calc
      },
    },
  });
  const s = await summarizeServer(client, 'srv');
  assert.deepEqual(s.cluster, { enabled: true, memberCount: 3, availableCount: 2, worstMemberMemoryPct: 90 });
});

test('summarizeServer.cluster.worstMemberMemoryPct is null when no member has usable memory data', async () => {
  const client = fakeClient({
    instances: [],
    resources: { cpu: { total: 4 }, memory: { used: 1, total: 8 } },
    cluster: { members: [{ server_name: 'node-a', status: 'Offline' }], states: {} },
  });
  const s = await summarizeServer(client, 'srv');
  assert.deepEqual(s.cluster, { enabled: true, memberCount: 1, availableCount: 0, worstMemberMemoryPct: null });
});

test('evaluateServerConfidence returns infrastructure + workloads', async () => {
  const client = fakeClient({ instances: [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {} }] });
  const r = await evaluateServerConfidence(client, 'srv');
  assert.ok(r.infrastructure && typeof r.infrastructure.score === 'number');
  assert.equal(r.workloads.length, 1);
});

test('evaluateServerConfidence limits concurrent snapshot reads to four', async () => {
  const instances = Array.from({ length: 5 }, (_, index) => ({ name: `workload-${index}`, status: 'Running', type: 'container', config: {}, state: {} }));
  const client = fakeClient({ instances });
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

  const result = evaluateServerConfidence(client, 'srv');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(maximumActive, 4);
  release();
  await result;
});

test('evaluateConfidenceFromInputs derives confidence without loading duplicate inputs', () => {
  const instances = [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {} }];
  const host = { cpuThreads: 4, memoryUsed: 1, memoryTotal: 8, pools: [] };
  const snapshotsByInstance = { a: [{ createdAt: '2026-08-17T06:00:00Z' }] };
  const result = evaluateConfidenceFromInputs({
    instances,
    host,
    snapshotsByInstance,
    guestUpdatesByInstance: { a: { available: true, pending: 0, os: 'apt' } },
  });

  assert.equal(result.workloads.length, 1);
  assert.equal(result.workloads[0].name, 'a');
  assert.equal(result.workloads[0].confidence.factors.find((factor) => factor.key === 'maintenance').earned, 10);
  assert.equal(result.infrastructure.workloadCount, 1);
});

test('evaluateServerConfidence.infrastructure.placementRisk is null for a standalone server', async () => {
  const client = fakeClient({ instances: [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {}, location: 'node-a' }] });
  const r = await evaluateServerConfidence(client, 'srv');
  assert.equal(r.infrastructure.placementRisk, null);
});

test('evaluateServerConfidence.infrastructure.placementRisk flags every instance piled on one cluster member', async () => {
  const client = fakeClient({
    instances: [
      { name: 'a', status: 'Running', type: 'container', config: {}, state: {}, location: 'node-a' },
      { name: 'b', status: 'Running', type: 'container', config: {}, state: {}, location: 'node-a' },
    ],
    cluster: { members: [{ server_name: 'node-a', status: 'Online' }, { server_name: 'node-b', status: 'Online' }], states: {} },
  });
  const r = await evaluateServerConfidence(client, 'srv');
  assert.equal(r.infrastructure.placementRisk?.member, 'node-a');
  assert.equal(r.infrastructure.placementRisk?.instanceCount, 2);
  assert.deepEqual(r.infrastructure.placementRisk?.idleMembers, ['node-b']);
  // The score itself must be unaffected by the placement risk — it's an advisory, not a
  // scored factor (rebalancing instances doesn't change any individual workload's state).
  const spread = fakeClient({
    instances: [
      { name: 'a', status: 'Running', type: 'container', config: {}, state: {}, location: 'node-a' },
      { name: 'b', status: 'Running', type: 'container', config: {}, state: {}, location: 'node-b' },
    ],
    cluster: { members: [{ server_name: 'node-a', status: 'Online' }, { server_name: 'node-b', status: 'Online' }], states: {} },
  });
  const spreadResult = await evaluateServerConfidence(spread, 'srv');
  assert.equal(spreadResult.infrastructure.placementRisk, null);
  assert.equal(r.infrastructure.score, spreadResult.infrastructure.score);
});

test('evaluateServerConfidence.infrastructure.placementRisk is null once instances are spread across more than one member', async () => {
  const client = fakeClient({
    instances: [
      { name: 'a', status: 'Running', type: 'container', config: {}, state: {}, location: 'node-a' },
      { name: 'b', status: 'Running', type: 'container', config: {}, state: {}, location: 'node-b' },
      { name: 'c', status: 'Running', type: 'container', config: {}, state: {}, location: 'node-a' },
    ],
    cluster: { members: [{ server_name: 'node-a', status: 'Online' }, { server_name: 'node-b', status: 'Online' }], states: {} },
  });
  const r = await evaluateServerConfidence(client, 'srv');
  assert.equal(r.infrastructure.placementRisk, null);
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
