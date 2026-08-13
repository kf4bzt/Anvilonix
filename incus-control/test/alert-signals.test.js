import test from 'node:test';
import assert from 'node:assert/strict';
import { gatherSignals } from '../lib/alertSignals.js';

const server = { id: 's1', name: 'tardis-lab' };

test('gatherSignals leaves members empty for a non-clustered server', async () => {
  const client = {
    listInstances: async () => [],
    listStoragePools: async () => [],
    getCluster: async () => ({ enabled: false }),
  };
  const signals = await gatherSignals(client, server);
  assert.deepEqual(signals.members, []);
});

test('gatherSignals enriches each cluster member with normalized cpu/memory via getClusterMemberState', async () => {
  const client = {
    listInstances: async () => [],
    listStoragePools: async () => [],
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'node-a', status: 'Online' }, { server_name: 'node-b', status: 'Online' }],
    getClusterMemberState: async (name) => (name === 'node-a'
      ? { sysinfo: { cpu_threads: 8, total_ram: 16000, free_ram: 4000 } }
      : { sysinfo: { cpu_threads: 4, total_ram: 8000, free_ram: 8000 } }),
  };
  const signals = await gatherSignals(client, server);
  assert.deepEqual(signals.members, [
    { name: 'node-a', url: '', status: 'Online', available: true, roles: [], architecture: '', message: '', cpuThreads: 8, memoryTotal: 16000, memoryUsed: 12000, incusVersion: '' },
    { name: 'node-b', url: '', status: 'Online', available: true, roles: [], architecture: '', message: '', cpuThreads: 4, memoryTotal: 8000, memoryUsed: 0, incusVersion: '' },
  ]);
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
