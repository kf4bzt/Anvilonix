import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHostResources, normalizeNetwork, normalizeProfile, normalizePool } from '../lib/health.js';

test('normalizeHostResources maps cpu.total/memory, defaults to 0', () => {
  assert.deepEqual(normalizeHostResources({ cpu: { total: 12 }, memory: { used: 100, total: 400 } }), { cpuThreads: 12, memoryUsed: 100, memoryTotal: 400 });
  assert.deepEqual(normalizeHostResources({}), { cpuThreads: 0, memoryUsed: 0, memoryTotal: 0 });
});

test('normalizeNetwork: managed bool + description default', () => {
  assert.deepEqual(normalizeNetwork({ name: 'br0', type: 'bridge', managed: true }), { name: 'br0', type: 'bridge', managed: true, description: '' });
  assert.equal(normalizeNetwork({ name: 'lo', type: 'loopback' }).managed, false);
});

test('normalizeProfile: usedBy count', () => {
  assert.deepEqual(normalizeProfile({ name: 'default', used_by: ['/1.0/instances/a', '/1.0/instances/b'] }), { name: 'default', description: '', usedBy: 2 });
  assert.equal(normalizeProfile({ name: 'x' }).usedBy, 0);
});

test('normalizePool: name/driver + space defaults to 0', () => {
  assert.deepEqual(normalizePool({ name: 'default', driver: 'btrfs' }, { used: 5, total: 20 }), { name: 'default', driver: 'btrfs', status: 'Unknown', used: 5, total: 20 });
  assert.deepEqual(normalizePool({ name: 'p' }, undefined), { name: 'p', driver: '', status: 'Unknown', used: 0, total: 0 });
});
