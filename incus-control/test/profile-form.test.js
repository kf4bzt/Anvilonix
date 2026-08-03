import test from 'node:test';
import assert from 'node:assert/strict';
import { DEVICE_TYPES, deviceTypeSchema, buildDevice, buildDevices, validateProfile } from '../lib/profileForm.js';

test('device schemas exist for the four form types', () => {
  assert.deepEqual(DEVICE_TYPES, ['nic', 'disk', 'gpu', 'proxy']);
  assert.ok(deviceTypeSchema('disk').fields.some((f) => f.key === 'pool'));
  // pool/network fields point the UI at installed resources for a dropdown
  assert.equal(deviceTypeSchema('disk').fields.find((f) => f.key === 'pool').optionsFrom, 'pools');
  assert.equal(deviceTypeSchema('nic').fields.find((f) => f.key === 'network').optionsFrom, 'networks');
  assert.equal(deviceTypeSchema('nope'), null);
});

test('buildDevice emits {type, ...nonblank strings}; raw type passes through', () => {
  assert.deepEqual(buildDevice('disk', { pool: 'incus', path: '/', size: '', source: '' }), { type: 'disk', pool: 'incus', path: '/' });
  assert.deepEqual(buildDevice('proxy', { listen: 'tcp:0.0.0.0:80', connect: 'tcp:127.0.0.1:80' }), { type: 'proxy', listen: 'tcp:0.0.0.0:80', connect: 'tcp:127.0.0.1:80' });
  assert.deepEqual(buildDevice('unix-char', { path: '/dev/ttyUSB0', mode: '0660' }), { type: 'unix-char', path: '/dev/ttyUSB0', mode: '0660' }); // raw passthrough
});

test('buildDevices assembles a name->device map, skipping unnamed', () => {
  const m = buildDevices([
    { name: 'root', type: 'disk', values: { pool: 'incus', path: '/' } },
    { name: 'eth0', type: 'nic', values: { network: 'incusbr0' } },
    { name: '', type: 'nic', values: { network: 'x' } },
  ]);
  assert.deepEqual(Object.keys(m), ['root', 'eth0']);
  assert.equal(m.root.type, 'disk'); assert.equal(m.eth0.network, 'incusbr0');
});

test('validateProfile enforces name (create), device names/types, and per-type required keys', () => {
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'root', type: 'disk', values: { pool: 'incus', path: '/' } }] }).ok, true);
  assert.equal(validateProfile({ name: 'bad name', devices: [] }).ok, false);
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'd', type: 'disk', values: {} }] }).ok, false);        // disk needs pool or source
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'x', type: 'proxy', values: { listen: 'tcp:...' } }] }).ok, false); // proxy needs connect
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'n', type: 'nic', values: {} }] }).ok, false);          // nic needs network or nictype
  assert.equal(validateProfile({ name: 'p', devices: [{ name: 'dup', type: 'nic', values: { network: 'a' } }, { name: 'dup', type: 'nic', values: { network: 'b' } }] }).ok, false); // dup name
  assert.equal(validateProfile({ devices: [] }, { edit: true }).ok, true);  // edit: no name required
});
