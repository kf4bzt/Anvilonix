import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nicDeviceFor, instanceNics } from '../lib/nic.js';

test('nicDeviceFor builds a managed-network nic', () => {
  assert.deepEqual(nicDeviceFor({ name: 'mgd', type: 'ovn', managed: true }, 'eth0'),
    { type: 'nic', name: 'eth0', network: 'mgd' });
});

test('nicDeviceFor builds an unmanaged-bridge nic (nictype+parent)', () => {
  assert.deepEqual(nicDeviceFor({ name: 'br0', type: 'bridge', managed: false }, 'eth1'),
    { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' });
});

test('nicDeviceFor defaults the interface name to eth0 and rejects non-attachable', () => {
  assert.equal(nicDeviceFor({ name: 'br0', type: 'bridge' }).name, 'eth0');
  assert.throws(() => nicDeviceFor({ name: 'ens3', type: 'physical', managed: false }), /not attachable/);
  assert.throws(() => nicDeviceFor({ name: 'lo', type: 'loopback' }), /not attachable/);
});

test('instanceNics parses nics, marks inherited, ignores non-nic devices', () => {
  const inst = {
    devices: { eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' }, root: { type: 'disk' } },
    expanded_devices: {
      eth0: { type: 'nic', name: 'eth0', nictype: 'bridged', parent: 'br0' }, // from a profile
      eth1: { type: 'nic', name: 'eth1', nictype: 'bridged', parent: 'br0' }, // instance-local
      root: { type: 'disk' },
    },
  };
  assert.deepEqual(instanceNics(inst), [
    { key: 'eth0', network: 'br0', name: 'eth0', inherited: true },
    { key: 'eth1', network: 'br0', name: 'eth1', inherited: false },
  ]);
});

test('instanceNics reads managed nic network key and empty when none', () => {
  assert.deepEqual(instanceNics({ expanded_devices: { eth0: { type: 'nic', name: 'eth0', network: 'mgd' } }, devices: {} }),
    [{ key: 'eth0', network: 'mgd', name: 'eth0', inherited: true }]);
  assert.deepEqual(instanceNics({ devices: {} }), []);
});
