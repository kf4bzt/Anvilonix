import test from 'node:test';
import assert from 'node:assert/strict';
import { gatherSignals } from '../lib/alertSignals.js';

const server = { id: 's1', name: 'tardis-lab' };

test('gatherSignals leaves members and memberPools empty for a non-clustered server, and evaluates pools untargeted as before', async () => {
  const client = {
    listInstances: async () => [],
    listStoragePools: async () => [{ name: 'default', driver: 'zfs' }],
    storagePoolResources: async (name, target) => { assert.equal(target, undefined); return { space: { used: 5, total: 10 } }; },
    getCluster: async () => ({ enabled: false }),
  };
  const signals = await gatherSignals(client, server);
  assert.deepEqual(signals.members, []);
  assert.deepEqual(signals.memberPools, []);
  assert.deepEqual(signals.pools, [{ name: 'default', used: 5, total: 10 }]);
});

test('gatherSignals enriches each cluster member with normalized memory via getClusterMemberState (cpuThreads stays 0 — alert evaluation never makes the extra per-member resources call cpuThreads requires)', async () => {
  const client = {
    listInstances: async () => [],
    listStoragePools: async () => [],
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node-a', status: 'Online' }, { server_name: 'node-b', status: 'Online' }],
    getClusterMemberState: async (name) => (name === 'node-a'
      ? { sysinfo: { total_ram: 16000, free_ram: 4000 } }
      : { sysinfo: { total_ram: 8000, free_ram: 8000 } }),
  };
  const signals = await gatherSignals(client, server);
  assert.deepEqual(signals.members, [
    { name: 'node-a', url: '', status: 'Online', available: true, roles: [], architecture: '', message: '', cpuThreads: 0, cpuVendor: '', cpuModel: '', memoryTotal: 16000, memoryUsed: 12000, storageTotal: 0, storageUsed: 0, incusVersion: '' },
    { name: 'node-b', url: '', status: 'Online', available: true, roles: [], architecture: '', message: '', cpuThreads: 0, cpuVendor: '', cpuModel: '', memoryTotal: 8000, memoryUsed: 0, storageTotal: 0, storageUsed: 0, incusVersion: '' },
  ]);
});

test('gatherSignals includes each instance\'s root disk used/total, reusing the same root-only reasoning as the UI\'s Disk column', async () => {
  const client = {
    listInstances: async () => [
      { name: 'web', status: 'Running', state: { disk: { root: { usage: 1000 }, data: { usage: 999999999 } } }, devices: { root: { type: 'disk', size: '10GiB' }, data: { type: 'disk', source: '/mnt/big' } } },
      { name: 'nolimit', status: 'Running', state: { disk: { root: { usage: 500 } } }, devices: { root: { type: 'disk' } } },
    ],
    listStoragePools: async () => [],
    getCluster: async () => ({ enabled: false }),
  };
  const signals = await gatherSignals(client, server);
  assert.deepEqual(signals.instances, [
    { name: 'web', status: 'Running', used: 1000, total: 10 * 1024 ** 3 },
    { name: 'nolimit', status: 'Running', used: 500, total: 0 },
  ]);
});

test('gatherSignals splits clustered pools: shared (ceph) stays in signals.pools untargeted, local drivers move to signals.memberPools per member via target=', async () => {
  const calls = [];
  const client = {
    listInstances: async () => [],
    listStoragePools: async () => [{ name: 'shared', driver: 'ceph' }, { name: 'local', driver: 'zfs' }],
    storagePoolResources: async (name, target) => {
      calls.push({ name, target });
      if (name === 'shared') return { space: { used: 100, total: 1000 } };
      return { space: { used: target === 'node-a' ? 10 : 20, total: 100 } };
    },
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node-a', status: 'Online' }, { server_name: 'node-b', status: 'Online' }],
    getClusterMemberState: async () => ({ sysinfo: { total_ram: 8000, free_ram: 4000 } }),
  };
  const signals = await gatherSignals(client, server);
  assert.deepEqual(signals.pools, [{ name: 'shared', used: 100, total: 1000 }]);
  assert.deepEqual(signals.memberPools.sort((a, b) => a.member.localeCompare(b.member)), [
    { member: 'node-a', name: 'local', used: 10, total: 100 },
    { member: 'node-b', name: 'local', used: 20, total: 100 },
  ]);
  // The shared pool must never be queried per-member, and the local pool must never be
  // queried untargeted — each pool's resources are fetched exactly the right way once.
  assert.equal(calls.some((c) => c.name === 'shared' && c.target), false);
  assert.equal(calls.some((c) => c.name === 'local' && !c.target), false);
});

test('gatherSignals tolerates a per-member pool resource fetch failing for one member without dropping the others', async () => {
  const client = {
    listInstances: async () => [],
    listStoragePools: async () => [{ name: 'local', driver: 'dir' }],
    storagePoolResources: async (name, target) => { if (target === 'node-a') throw new Error('unreachable'); return { space: { used: 1, total: 2 } }; },
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node-a', status: 'Online' }, { server_name: 'node-b', status: 'Online' }],
    getClusterMemberState: async () => ({ sysinfo: { total_ram: 8000, free_ram: 4000 } }),
  };
  const signals = await gatherSignals(client, server);
  assert.deepEqual(signals.memberPools, [{ member: 'node-b', name: 'local', used: 1, total: 2 }]);
});

test('gatherSignals falls back to zeroed resource fields (not a thrown error) when a member state fetch fails', async () => {
  const client = {
    listInstances: async () => [],
    listStoragePools: async () => [],
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node-a', status: 'Offline' }],
    getClusterMemberState: async () => { throw new Error('unreachable'); },
  };
  const signals = await gatherSignals(client, server);
  assert.equal(signals.members.length, 1);
  assert.equal(signals.members[0].status, 'Offline');
  assert.equal(signals.members[0].memoryTotal, 0);
  assert.equal(signals.members[0].memoryUsed, 0);
});
