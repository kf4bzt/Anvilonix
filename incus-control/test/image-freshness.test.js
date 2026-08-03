import test from 'node:test';
import assert from 'node:assert/strict';
import { imageMetaFromInstanceConfig, isImageOutdated, findLatestSerial } from '../lib/imageFreshness.js';

test('imageMetaFromInstanceConfig extracts image.* keys; null when os/release/serial are incomplete', () => {
  assert.deepEqual(
    imageMetaFromInstanceConfig({ 'image.os': 'Ubuntu', 'image.release': 'noble', 'image.serial': '20260803_07:42', 'image.architecture': 'amd64', 'image.variant': 'default', 'limits.cpu': '2' }),
    { os: 'Ubuntu', release: 'noble', serial: '20260803_07:42', arch: 'amd64', variant: 'default' },
  );
  assert.equal(imageMetaFromInstanceConfig({ 'image.id': 'louislam/uptime-kuma:2', 'image.type': 'oci' }), null); // OCI instance
  assert.equal(imageMetaFromInstanceConfig({}), null);
  assert.equal(imageMetaFromInstanceConfig({ 'image.os': 'Ubuntu' }), null); // missing release/serial
});

test('isImageOutdated compares zero-padded date-serials as plain strings; unknowns are never outdated', () => {
  assert.equal(isImageOutdated('20260615_00:00', '20260802_23:08'), true);
  assert.equal(isImageOutdated('20260802_23:08', '20260802_23:08'), false);
  assert.equal(isImageOutdated('20260803_00:00', '20260802_23:08'), false);
  assert.equal(isImageOutdated('', '20260802_23:08'), false);
  assert.equal(isImageOutdated('20260802_23:08', ''), false);
});

test('findLatestSerial matches os + (release OR releaseRaw) + type, returns the max serial', () => {
  const catalog = [
    { alias: 'ubuntu/noble', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: true, vm: false, serial: '20260801_00:00' },
    { alias: 'ubuntu/noble/cloud', os: 'Ubuntu', release: '24.04 LTS', releaseRaw: 'noble', variant: 'cloud', container: true, vm: false, serial: '20260802_23:08' }, // release differs, releaseRaw matches
    { alias: 'ubuntu/noble/vm', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: false, vm: true, serial: '20260730_00:00' }, // wrong type (vm) for a container lookup
    { alias: 'debian/12', os: 'Debian', release: 'bookworm', releaseRaw: '12', variant: 'default', container: true, vm: false, serial: '20260803_00:00' }, // wrong os
  ];
  const meta = { os: 'ubuntu', release: 'noble', arch: 'amd64', variant: '', isVm: false }; // case-insensitive os; no variant filter since instance variant is empty
  assert.equal(findLatestSerial(catalog, meta), '20260802_23:08'); // matches both noble entries (release or releaseRaw), picks the newer serial; excludes the vm-only and debian entries
});

test('findLatestSerial applies the variant filter only when instanceMeta.variant is non-empty', () => {
  const catalog = [
    { alias: 'a', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: true, vm: false, serial: '20260801_00:00' },
    { alias: 'b', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'cloud', container: true, vm: false, serial: '20260805_00:00' },
  ];
  assert.equal(findLatestSerial(catalog, { os: 'Ubuntu', release: 'noble', arch: 'amd64', variant: 'default', isVm: false }), '20260801_00:00'); // variant filter narrows to just "a"
  assert.equal(findLatestSerial(catalog, { os: 'Ubuntu', release: 'noble', arch: 'amd64', variant: '', isVm: false }), '20260805_00:00'); // no variant filter -> both match, newest wins
});

test('findLatestSerial returns null when nothing matches', () => {
  const catalog = [{ alias: 'a', os: 'Debian', release: 'bookworm', releaseRaw: '12', variant: 'default', container: true, vm: false, serial: '20260801_00:00' }];
  assert.equal(findLatestSerial(catalog, { os: 'Alpine', release: 'edge', arch: 'amd64', variant: '', isVm: false }), null);
});
