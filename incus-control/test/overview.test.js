import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeServer, evaluateConfidenceFromInputs, evaluateServerConfidence } from '../lib/overview.js';

// getResources and storagePoolResources are each called two ways in production: untargeted
// (for the single-server/host-level view evaluateServerConfidence reads) and per-member-
// targeted (for summarizeCluster's cluster-wide CPU/storage sum) — cluster.memberResources/
// cluster.memberPoolSpace, keyed by member name, let a test fixture answer the targeted shape
// distinctly from the untargeted one.
function fakeClient({ instances = [], resources = {}, pools = [], poolSpace = {}, snapshots = [], cluster = null } = {}) {
  const base = {
    listInstances: async () => instances,
    getResources: async (memberName) => {
      if (memberName && cluster?.memberResources) return cluster.memberResources[memberName] ?? {};
      return resources;
    },
    listStoragePools: async () => pools,
    storagePoolResources: async (_poolName, memberName) => {
      if (memberName && cluster?.memberPoolSpace) return cluster.memberPoolSpace[memberName] ?? {};
      return poolSpace;
    },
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
      // Empty (not omitted): without this, per-member getResources() would fall back to the
      // fixture's top-level `resources` (meant for the untargeted/host-level call) and every
      // member would incidentally pick up its cpuThreads — this test isn't about CPU, so keep
      // it explicitly zero.
      memberResources: {},
    },
  });
  const s = await summarizeServer(client, 'srv');
  assert.deepEqual(s.cluster, {
    enabled: true, memberNames: ['node-a', 'node-b', 'node-c'], memberCount: 3, availableCount: 2, worstMemberMemoryPct: 90,
    cpuThreads: 0, memoryTotal: 200, memoryUsed: 110, storageTotal: 0, storageUsed: 0,
  });
});

test('summarizeServer.cluster.worstMemberMemoryPct is null when no member has usable memory data', async () => {
  const client = fakeClient({
    instances: [],
    resources: { cpu: { total: 4 }, memory: { used: 1, total: 8 } },
    cluster: { members: [{ server_name: 'node-a', status: 'Offline' }], states: {}, memberResources: {} },
  });
  const s = await summarizeServer(client, 'srv');
  assert.deepEqual(s.cluster, {
    enabled: true, memberNames: ['node-a'], memberCount: 1, availableCount: 0, worstMemberMemoryPct: null,
    cpuThreads: 0, memoryTotal: 0, memoryUsed: 0, storageTotal: 0, storageUsed: 0,
  });
});

test('summarizeServer.cluster sums cpuThreads and storage across members, matching routes/cluster.js\'s per-member-targeted storagePoolResources pattern (offline member contributes 0 to every sum)', async () => {
  const client = fakeClient({
    instances: [],
    resources: { cpu: { total: 4 }, memory: { used: 1, total: 8 } },
    pools: [{ name: 'default', driver: 'dir' }],
    cluster: {
      members: [
        { server_name: 'node-a', status: 'Online' },
        { server_name: 'node-b', status: 'Online' },
        { server_name: 'node-c', status: 'Offline' },
      ],
      states: {
        'node-a': { sysinfo: { total_ram: 100, free_ram: 40 } },
        'node-b': { sysinfo: { total_ram: 100, free_ram: 60 } },
        // node-c: no state — contributes 0 memory, same as the existing offline handling
      },
      // cpuThreads comes from the per-member getResources() call, NOT cluster-member-state
      // sysinfo (which has no CPU field at all) — see normalizeMember's comment.
      memberResources: {
        'node-a': { cpu: { total: 8 } },
        'node-b': { cpu: { total: 16 } },
        // node-c: no entry — getResources('node-c') resolves to {} via the fixture's default,
        // and normalizeMember already treats a missing resources.cpu.total as 0
      },
      memberPoolSpace: {
        'node-a': { space: { used: 30, total: 100 } },
        'node-b': { space: { used: 10, total: 50 } },
        // node-c: no entry — storagePoolResources(pool, 'node-c') resolves to {} via the fixture's
        // default, and sumMemberStorage already treats a missing/empty space as 0 used/0 total
      },
    },
  });
  const s = await summarizeServer(client, 'srv');
  assert.equal(s.cluster.cpuThreads, 24); // 8 + 16 + 0
  assert.equal(s.cluster.memoryTotal, 200); // 100 + 100 + 0
  assert.equal(s.cluster.memoryUsed, 100); // 60 + 40 + 0
  assert.equal(s.cluster.storageTotal, 150); // 100 + 50 + 0
  assert.equal(s.cluster.storageUsed, 40); // 30 + 10 + 0
});

test('summarizeServer.fleetCapacity uses the plain host numbers for a standalone server', async () => {
  const client = fakeClient({
    instances: [],
    resources: { cpu: { total: 8 }, memory: { used: 4, total: 16 } },
    pools: [{ name: 'default', driver: 'btrfs' }],
    poolSpace: { space: { used: 20, total: 200 } },
  });
  const s = await summarizeServer(client, 'srv');
  assert.deepEqual(s.fleetCapacity, { cpuThreads: 8, memoryUsed: 4, memoryTotal: 16, storageUsed: 20, storageTotal: 200 });
});

// Regression guard: it's easy to accidentally wire fleetCapacity to the single-node host.*
// fields for a clustered server too — those only reflect whichever member was actually
// contacted, not the cluster's true total, so this asserts fleetCapacity uses the cluster-wide
// sums (deliberately different from the host.* numbers below) rather than host.*.
test('summarizeServer.fleetCapacity uses cluster-wide sums (not the single contacted node\'s host.* numbers) for a clustered server', async () => {
  const client = fakeClient({
    instances: [],
    resources: { cpu: { total: 4 }, memory: { used: 1, total: 8 } }, // the ONE contacted node's own view — must NOT appear in fleetCapacity
    pools: [{ name: 'default', driver: 'dir' }],
    poolSpace: { space: { used: 999, total: 999 } }, // likewise must NOT appear — this is the untargeted/host-level call
    cluster: {
      members: [
        { server_name: 'node-a', status: 'Online' },
        { server_name: 'node-b', status: 'Online' },
      ],
      states: {
        'node-a': { sysinfo: { total_ram: 100, free_ram: 40 } },
        'node-b': { sysinfo: { total_ram: 100, free_ram: 60 } },
      },
      memberResources: {
        'node-a': { cpu: { total: 8 } },
        'node-b': { cpu: { total: 16 } },
      },
      memberPoolSpace: {
        'node-a': { space: { used: 30, total: 100 } },
        'node-b': { space: { used: 10, total: 50 } },
      },
    },
  });
  const s = await summarizeServer(client, 'srv');
  assert.deepEqual(s.fleetCapacity, { cpuThreads: 24, memoryUsed: 100, memoryTotal: 200, storageUsed: 40, storageTotal: 150 });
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
