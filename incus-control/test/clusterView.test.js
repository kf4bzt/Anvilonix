import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMember, normalizeCpuModel, sumMemberStorage } from '../lib/clusterView.js';

test('normalizeCpuModel extracts vendor/model from the first socket, tolerating missing data', () => {
  const full = normalizeCpuModel({ cpu: { sockets: [{ vendor: 'AuthenticAMD', name: 'AMD Ryzen 5 3600 6-Core Processor' }] } });
  assert.deepEqual(full, { vendor: 'AuthenticAMD', model: 'AMD Ryzen 5 3600 6-Core Processor' });
  // Only the first socket — a placement picker glance, not a full hardware inventory.
  const multiSocket = normalizeCpuModel({ cpu: { sockets: [{ vendor: 'GenuineIntel', name: 'Intel Xeon E5-2670' }, { vendor: 'GenuineIntel', name: 'Intel Xeon E5-2670' }] } });
  assert.equal(multiSocket.model, 'Intel Xeon E5-2670');
  assert.deepEqual(normalizeCpuModel({}), { vendor: '', model: '' });
  assert.deepEqual(normalizeCpuModel({ cpu: {} }), { vendor: '', model: '' });
  assert.deepEqual(normalizeCpuModel({ cpu: { sockets: [] } }), { vendor: '', model: '' });
  assert.deepEqual(normalizeCpuModel(), { vendor: '', model: '' });
});

test('normalizeMember merges member + state, tolerates missing state', () => {
  const m = normalizeMember(
    { server_name: 'node-a', url: 'https://a:8443', status: 'Online', roles: ['database'], architecture: 'x86_64', message: 'fully operational' },
    { sysinfo: { logical_cpus: 12, total_ram: 32000, free_ram: 20000 } },
  );
  assert.equal(m.name, 'node-a');
  assert.equal(m.url, 'https://a:8443');
  assert.equal(m.status, 'Online');
  assert.deepEqual(m.roles, ['database']);
  assert.equal(m.cpuThreads, 12);
  assert.equal(m.memoryTotal, 32000);
  assert.equal(m.memoryUsed, 12000); // total - free

  const offline = normalizeMember({ server_name: 'node-b', status: 'Offline' }, null);
  assert.equal(offline.name, 'node-b');
  assert.equal(offline.status, 'Offline');
  assert.equal(offline.cpuThreads, 0);
  assert.equal(offline.memoryTotal, 0);

  // Fully-used RAM (free_ram 0) must report all of total as used, not 0.
  const full = normalizeMember({ server_name: 'node-c' }, { sysinfo: { total_ram: 16000, free_ram: 0 } });
  assert.equal(full.memoryUsed, 16000);
});

// Regression: production showed 0 CPU threads for every cluster member because this field
// was originally read from "cpu_threads", a name Incus's real ClusterMemberSysInfo API never
// actually returns — the true field is "logical_cpus". cpu_threads is kept as a defensive
// fallback (in case some Incus version really does use it), but logical_cpus must win when
// both are present, since that's the name real Incus responses actually carry.
test('normalizeMember reads cpuThreads from the real Incus field name "logical_cpus", falling back to "cpu_threads" only if logical_cpus is absent', () => {
  const real = normalizeMember({ server_name: 'node-a', status: 'Online' }, { sysinfo: { logical_cpus: 16 } });
  assert.equal(real.cpuThreads, 16);
  const fallback = normalizeMember({ server_name: 'node-b', status: 'Online' }, { sysinfo: { cpu_threads: 8 } });
  assert.equal(fallback.cpuThreads, 8);
  const bothPresent = normalizeMember({ server_name: 'node-c', status: 'Online' }, { sysinfo: { logical_cpus: 32, cpu_threads: 4 } });
  assert.equal(bothPresent.cpuThreads, 32);
  const neither = normalizeMember({ server_name: 'node-d', status: 'Online' }, { sysinfo: {} });
  assert.equal(neither.cpuThreads, 0);
});

test('normalizeMember flags availability from status (Online only)', () => {
  assert.equal(normalizeMember({ server_name: 'a', status: 'Online' }).available, true);
  assert.equal(normalizeMember({ server_name: 'a', status: ' online ' }).available, true); // tolerant
  assert.equal(normalizeMember({ server_name: 'b', status: 'Evacuated' }).available, false);
  assert.equal(normalizeMember({ server_name: 'c', status: 'Offline' }).available, false);
  assert.equal(normalizeMember({ server_name: 'd' }).available, false); // Unknown default
});

test('normalizeMember includes incusVersion when provided, empty string when not', () => {
  const withVersion = normalizeMember({ server_name: 'node-a', status: 'Online' }, null, '7.3.0');
  assert.equal(withVersion.incusVersion, '7.3.0');
  const withoutVersion = normalizeMember({ server_name: 'node-b', status: 'Online' }, null);
  assert.equal(withoutVersion.incusVersion, '');
});

test('normalizeMember includes cpuVendor/cpuModel when resources is provided, empty strings when not', () => {
  const resources = { cpu: { sockets: [{ vendor: 'AuthenticAMD', name: 'AMD Ryzen 5 3600' }] } };
  const withResources = normalizeMember({ server_name: 'node-a', status: 'Online' }, null, '', resources);
  assert.equal(withResources.cpuVendor, 'AuthenticAMD');
  assert.equal(withResources.cpuModel, 'AMD Ryzen 5 3600');
  // Existing callers (alert evaluation, Fleet Overview, Jarvis) don't pass resources at
  // all — must not throw, and must report empty rather than undefined.
  const withoutResources = normalizeMember({ server_name: 'node-b', status: 'Online' });
  assert.equal(withoutResources.cpuVendor, '');
  assert.equal(withoutResources.cpuModel, '');
});

test('sumMemberStorage sums used/total across pool resource responses, tolerating null (failed fetch) entries', () => {
  const sum = sumMemberStorage([
    { space: { used: 1000, total: 5000 } },
    { space: { used: 2000, total: 5000 } },
    null,
  ]);
  assert.deepEqual(sum, { used: 3000, total: 10000 });
  assert.deepEqual(sumMemberStorage([]), { used: 0, total: 0 });
  assert.deepEqual(sumMemberStorage(), { used: 0, total: 0 });
});

test('normalizeMember includes storageUsed/storageTotal when storage is provided, zero when not', () => {
  const withStorage = normalizeMember({ server_name: 'node-a', status: 'Online' }, null, '', null, { used: 3000, total: 10000 });
  assert.equal(withStorage.storageUsed, 3000);
  assert.equal(withStorage.storageTotal, 10000);
  const withoutStorage = normalizeMember({ server_name: 'node-b', status: 'Online' });
  assert.equal(withoutStorage.storageUsed, 0);
  assert.equal(withoutStorage.storageTotal, 0);
});
