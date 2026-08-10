import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMember } from '../lib/clusterView.js';

test('normalizeMember merges member + state, tolerates missing state', () => {
  const m = normalizeMember(
    { server_name: 'node-a', url: 'https://a:8443', status: 'Online', roles: ['database'], architecture: 'x86_64', message: 'fully operational' },
    { sysinfo: { cpu_threads: 12, total_ram: 32000, free_ram: 20000 } },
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
