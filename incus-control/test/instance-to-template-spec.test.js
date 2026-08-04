// incus-control/test/instance-to-template-spec.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { instanceToTemplateSpec } from '../lib/instanceToTemplateSpec.js';

test('derives imageFingerprint/type/cpu/memory/profiles from a container instance', () => {
  const inst = {
    type: 'container',
    config: { 'volatile.base_image': 'abc123', 'limits.cpu': '2', 'limits.memory': '2GiB' },
    profiles: ['default', 'web'],
    expanded_devices: {},
  };
  assert.deepEqual(instanceToTemplateSpec(inst), {
    type: 'container', imageFingerprint: 'abc123', cpu: '2', memory: '2GiB', profiles: ['default', 'web'], ports: [], start: true,
  });
});

test('omits imageFingerprint/cpu/memory when absent; profiles/ports default to empty arrays', () => {
  const inst = { type: 'virtual-machine', config: {}, profiles: [], expanded_devices: {} };
  const spec = instanceToTemplateSpec(inst);
  assert.equal('imageFingerprint' in spec, false);
  assert.equal('cpu' in spec, false);
  assert.equal('memory' in spec, false);
  assert.deepEqual(spec.profiles, []);
  assert.deepEqual(spec.ports, []);
  assert.equal(spec.type, 'virtual-machine');
  assert.equal(spec.start, true);
});

test('network is set from the first managed nic device; unmanaged (bridged/parent) devices do not count', () => {
  const unmanaged = { type: 'container', config: {}, profiles: [], expanded_devices: { eth0: { type: 'nic', nictype: 'bridged', parent: 'br0' } } };
  assert.equal('network' in instanceToTemplateSpec(unmanaged), false);

  const managed = { type: 'container', config: {}, profiles: [], expanded_devices: { eth0: { type: 'nic', network: 'my-managed-net' } } };
  assert.equal(instanceToTemplateSpec(managed).network, 'my-managed-net');
});

test('ports are derived via instancePorts and the key field is dropped', () => {
  const inst = {
    type: 'container', config: {}, profiles: [],
    expanded_devices: { 'port-tcp-3001': { type: 'proxy', listen: 'tcp:0.0.0.0:3001', connect: 'tcp:127.0.0.1:3001' } },
  };
  assert.deepEqual(instanceToTemplateSpec(inst).ports, [{ host: '3001', container: '3001', protocol: 'tcp' }]);
});
