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
    { sysinfo: { total_ram: 32000, free_ram: 20000 } },
    '', { cpu: { total: 12 } },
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

// Regression: production showed 0 CPU threads for every cluster member no matter what field
// name was tried on cluster-member-state's sysinfo ("cpu_threads", then "logical_cpus") —
// confirmed against a real cluster's actual /1.0/cluster/members/<name>/state response that
// ClusterMemberSysInfo has NO cpu-count field at all (only buffered_ram/free_ram/free_swap/
// load_averages/processes/shared_ram/total_ram/total_swap/uptime). The real source is the
// per-member /1.0/resources?target=<name> call's resources.cpu.total — the exact same field
// normalizeHostResources (lib/health.js) already reads for a standalone server's cpuThreads —
// via the `resources` param, same one cpuVendor/cpuModel already use.
test('normalizeMember reads cpuThreads from resources.cpu.total, never from cluster-member-state sysinfo (which has no CPU field)', () => {
  const withResources = normalizeMember({ server_name: 'node-a', status: 'Online' }, { sysinfo: { total_ram: 100, free_ram: 50 } }, '', { cpu: { total: 16 } });
  assert.equal(withResources.cpuThreads, 16);
  // A sysinfo blob carrying either of the previously-guessed (wrong) field names must be
  // ignored entirely — cpuThreads only ever comes from resources now.
  const sysinfoGuessesIgnored = normalizeMember({ server_name: 'node-b', status: 'Online' }, { sysinfo: { logical_cpus: 99, cpu_threads: 99 } });
  assert.equal(sysinfoGuessesIgnored.cpuThreads, 0);
  const noResources = normalizeMember({ server_name: 'node-c', status: 'Online' }, { sysinfo: { total_ram: 100, free_ram: 50 } });
  assert.equal(noResources.cpuThreads, 0);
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

test('normalizeMember includes cpuVendor/cpuModel/cpuThreads when resources is provided, empty/zero when not', () => {
  const resources = { cpu: { total: 8, sockets: [{ vendor: 'AuthenticAMD', name: 'AMD Ryzen 5 3600' }] } };
  const withResources = normalizeMember({ server_name: 'node-a', status: 'Online' }, null, '', resources);
  assert.equal(withResources.cpuVendor, 'AuthenticAMD');
  assert.equal(withResources.cpuModel, 'AMD Ryzen 5 3600');
  assert.equal(withResources.cpuThreads, 8);
  // Existing callers (alert evaluation, Jarvis) don't pass resources at all — must not
  // throw, and must report empty/zero rather than undefined.
  const withoutResources = normalizeMember({ server_name: 'node-b', status: 'Online' });
  assert.equal(withoutResources.cpuVendor, '');
  assert.equal(withoutResources.cpuModel, '');
  assert.equal(withoutResources.cpuThreads, 0);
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
