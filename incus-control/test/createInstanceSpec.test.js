import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCreateSpec } from '../lib/createInstanceSpec.js';

test('buildCreateSpec omits config entirely when nothing curated is set', () => {
  const spec = buildCreateSpec({ name: 'web-1', image: 'debian/12' });
  assert.equal('config' in spec, false);
});

test('buildCreateSpec sets cloud-init.* config keys from cloudInit* body fields, same as limits.cpu/limits.memory', () => {
  const spec = buildCreateSpec({
    name: 'web-1',
    image: 'debian/12',
    cpu: '2',
    cloudInitUserData: '#cloud-config\npackages:\n  - htop',
    cloudInitVendorData: 'vendor stuff',
    cloudInitNetworkConfig: 'version: 2',
  });
  assert.equal(spec.config['limits.cpu'], '2');
  assert.equal(spec.config['cloud-init.user-data'], '#cloud-config\npackages:\n  - htop');
  assert.equal(spec.config['cloud-init.vendor-data'], 'vendor stuff');
  assert.equal(spec.config['cloud-init.network-config'], 'version: 2');
});

test('buildCreateSpec applies cloud-init to both containers and virtual machines identically', () => {
  const container = buildCreateSpec({ name: 'c-1', image: 'debian/12', type: 'container', cloudInitUserData: '#cloud-config' });
  const vm = buildCreateSpec({ name: 'v-1', image: 'debian/12', type: 'virtual-machine', cloudInitUserData: '#cloud-config' });
  assert.equal(container.config['cloud-init.user-data'], '#cloud-config');
  assert.equal(vm.config['cloud-init.user-data'], '#cloud-config');
});

test('buildCreateSpec omits a cloud-init key entirely when not provided, rather than sending an empty string', () => {
  const spec = buildCreateSpec({ name: 'web-1', image: 'debian/12', cloudInitUserData: '#cloud-config' });
  assert.equal('cloud-init.vendor-data' in spec.config, false);
  assert.equal('cloud-init.network-config' in spec.config, false);
});

test('buildCreateSpec builds devices from a generic devices array via buildDevices()', () => {
  const spec = buildCreateSpec({ name: 'web-1', image: 'debian/12', devices: [{ name: 'eth0', type: 'nic', values: { network: 'br0' } }] });
  assert.deepEqual(spec.devices, { eth0: { type: 'nic', network: 'br0' } });
});

test('buildCreateSpec: the hardcoded root disk wins over a devices entry also named "root"', () => {
  const spec = buildCreateSpec({
    name: 'web-1', image: 'debian/12', disk: '20', pool: 'fast',
    devices: [{ name: 'root', type: 'disk', values: { pool: 'slow', path: '/should-not-win' } }],
  });
  assert.deepEqual(spec.devices.root, { type: 'disk', pool: 'fast', path: '/', size: '20' });
});

test('buildCreateSpec: a caller-supplied "config" device on a VM is preserved, not overwritten by the auto agent disk', () => {
  const spec = buildCreateSpec({
    name: 'vm-1', image: 'debian/12', type: 'virtual-machine',
    devices: [{ name: 'config', type: 'disk', values: { source: 'custom:config' } }],
  });
  assert.deepEqual(spec.devices.config, { type: 'disk', source: 'custom:config' });
});

test('buildCreateSpec: devices absent alongside ports still produces proxy devices unaffected', () => {
  const spec = buildCreateSpec({ name: 'web-1', image: 'debian/12', ports: [{ host: '80', container: '80', protocol: 'tcp' }] });
  assert.ok(Object.keys(spec.devices).length > 0);
});
