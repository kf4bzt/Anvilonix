import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proxyDevicesFromPorts, proxyDeviceEntry } from '../lib/ports.js';

test('single tcp mapping builds the expected proxy device', () => {
  assert.deepEqual(proxyDevicesFromPorts([{ host: 8080, container: 80, protocol: 'tcp' }]), {
    'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
  });
});

test('protocol defaults to tcp when omitted or unknown; udp honored', () => {
  assert.deepEqual(proxyDevicesFromPorts([{ host: 53, container: 53, protocol: 'udp' }]), {
    'port-udp-53': { type: 'proxy', listen: 'udp:0.0.0.0:53', connect: 'udp:127.0.0.1:53' },
  });
  assert.deepEqual(proxyDevicesFromPorts([{ host: 90, container: 90, protocol: 'weird' }]), {
    'port-tcp-90': { type: 'proxy', listen: 'tcp:0.0.0.0:90', connect: 'tcp:127.0.0.1:90' },
  });
});

test('string port numbers are coerced', () => {
  assert.deepEqual(proxyDevicesFromPorts([{ host: '8080', container: '80' }]), {
    'port-tcp-8080': { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
  });
});

test('multiple mappings produce multiple devices', () => {
  const d = proxyDevicesFromPorts([
    { host: 8080, container: 80, protocol: 'tcp' },
    { host: 5353, container: 53, protocol: 'udp' },
  ]);
  assert.equal(Object.keys(d).length, 2);
  assert.ok(d['port-tcp-8080'] && d['port-udp-5353']);
});

test('fully-empty rows are skipped; non-array yields {}', () => {
  assert.deepEqual(proxyDevicesFromPorts([{ host: '', container: '' }, { host: null, container: undefined }]), {});
  assert.deepEqual(proxyDevicesFromPorts(undefined), {});
  assert.deepEqual(proxyDevicesFromPorts('nope'), {});
});

test('out-of-range and non-numeric ports throw', () => {
  assert.throws(() => proxyDevicesFromPorts([{ host: 0, container: 80 }]), /invalid host port/);
  assert.throws(() => proxyDevicesFromPorts([{ host: 70000, container: 80 }]), /invalid host port/);
  assert.throws(() => proxyDevicesFromPorts([{ host: 8080, container: 'abc' }]), /invalid container port/);
  assert.throws(() => proxyDevicesFromPorts([{ host: 8080, container: 0 }]), /invalid container port/);
});

test('a row with only one side filled is invalid (throws), not skipped', () => {
  assert.throws(() => proxyDevicesFromPorts([{ host: 8080, container: '' }]), /invalid container port/);
});

test('duplicate host+protocol throws', () => {
  assert.throws(() => proxyDevicesFromPorts([
    { host: 8080, container: 80 },
    { host: 8080, container: 81 },
  ]), /duplicate host port/);
});

test('proxyDeviceEntry builds a single {key, device} for a valid mapping', () => {
  assert.deepEqual(proxyDeviceEntry({ host: 8080, container: 80, protocol: 'tcp' }), {
    key: 'port-tcp-8080',
    device: { type: 'proxy', listen: 'tcp:0.0.0.0:8080', connect: 'tcp:127.0.0.1:80' },
  });
  assert.equal(proxyDeviceEntry({ host: 53, container: 53, protocol: 'udp' }).key, 'port-udp-53');
});

test('proxyDeviceEntry throws on missing pair and on invalid ports', () => {
  assert.throws(() => proxyDeviceEntry({ host: '', container: '' }), /required/);
  assert.throws(() => proxyDeviceEntry({}), /required/);
  assert.throws(() => proxyDeviceEntry({ host: 70000, container: 80 }), /invalid host port/);
  assert.throws(() => proxyDeviceEntry({ host: 8080, container: 'x' }), /invalid container port/);
});
