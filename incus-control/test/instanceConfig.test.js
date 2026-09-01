import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CURATED_KEYS, CLOUD_INIT_KEYS, validateConfigEdit, mergeConfig, changedKeys, restartRequired, validateDiskSize,
} from '../lib/instanceConfig.js';

test('CURATED_KEYS are the two limits', () => {
  assert.deepEqual(CURATED_KEYS, ['limits.cpu', 'limits.memory']);
});

test('CLOUD_INIT_KEYS are the three cloud-init config keys', () => {
  assert.deepEqual(CLOUD_INIT_KEYS, ['cloud-init.user-data', 'cloud-init.vendor-data', 'cloud-init.network-config']);
});

test('validateConfigEdit accepts good curated values', () => {
  const i = validateConfigEdit({ description: 'web', cpu: '2', memory: '2GiB' });
  assert.equal(i.description, 'web');
  assert.equal(i.cpu, '2');
  assert.equal(i.memory, '2GiB');
  assert.deepEqual(i.config, {});
});

test('validateConfigEdit treats blank/absent cpu+memory as unset', () => {
  const i = validateConfigEdit({ cpu: '', memory: '' });
  assert.equal(i.cpu, '');
  assert.equal(i.memory, '');
  assert.equal('description' in i, false);
});

test('validateConfigEdit rejects bad cpu, memory, long description', () => {
  assert.throws(() => validateConfigEdit({ cpu: '2.5' }), /whole number/);
  assert.throws(() => validateConfigEdit({ cpu: '-1' }), /whole number/);
  assert.throws(() => validateConfigEdit({ memory: '2gigs' }), /512MiB/);
  assert.throws(() => validateConfigEdit({ description: 'x'.repeat(256) }), /255/);
});

test('validateConfigEdit validates advanced keys and blocks curated/protected', () => {
  const i = validateConfigEdit({ config: { 'boot.autostart': 'true', 'limits.processes': '100' } });
  assert.deepEqual(i.config, { 'boot.autostart': 'true', 'limits.processes': '100' });
  assert.throws(() => validateConfigEdit({ config: { 'Bad Key': 'x' } }), /invalid config key/);
  assert.throws(() => validateConfigEdit({ config: { 'limits.cpu': '4' } }), /CPU\/Memory fields/);
  assert.throws(() => validateConfigEdit({ config: { 'volatile.uuid': 'x' } }), /managed by Incus/);
});

test('validateConfigEdit accepts Incus CPU sets and bare-byte memory', () => {
  assert.equal(validateConfigEdit({ cpu: '0-3' }).cpu, '0-3');
  assert.equal(validateConfigEdit({ cpu: '2,4' }).cpu, '2,4');
  assert.equal(validateConfigEdit({ memory: '2147483648' }).memory, '2147483648');
});

test('validateConfigEdit rejects a memory limit below the 16MiB floor, even though it is format-valid', () => {
  assert.throws(() => validateConfigEdit({ memory: '1B' }), /too small/);
  assert.throws(() => validateConfigEdit({ memory: '0B' }), /too small/);
  assert.throws(() => validateConfigEdit({ memory: '0' }), /too small/);
});

test('validateConfigEdit accepts a memory limit at or just above the 16MiB floor', () => {
  assert.equal(validateConfigEdit({ memory: '16MiB' }).memory, '16MiB'); // boundary, inclusive
  assert.equal(validateConfigEdit({ memory: '32MiB' }).memory, '32MiB');
});

test('validateConfigEdit accepts a memory percentage unchanged, bypassing the floor entirely', () => {
  assert.equal(validateConfigEdit({ memory: '50%' }).memory, '50%');
  assert.equal(validateConfigEdit({ memory: '1%' }).memory, '1%'); // absurd-looking, but percentage is host-relative — not this check's job
});

test('validateConfigEdit rejects a plain CPU count of zero, but not a CPU set containing "0"', () => {
  assert.throws(() => validateConfigEdit({ cpu: '0' }), /whole number/);
  assert.equal(validateConfigEdit({ cpu: '0-3' }).cpu, '0-3'); // a set, not a count — non-empty by construction
  assert.equal(validateConfigEdit({ cpu: '0,2' }).cpu, '0,2');
});

test('validateConfigEdit accepts cloud-init fields as free-form strings, no YAML schema enforced', () => {
  const i = validateConfigEdit({
    cloudInitUserData: '#cloud-config\npackages:\n  - htop',
    cloudInitVendorData: 'not even valid yaml but not this app\'s job to reject it',
    cloudInitNetworkConfig: 'version: 2',
  });
  assert.equal(i.cloudInitUserData, '#cloud-config\npackages:\n  - htop');
  assert.equal(i.cloudInitVendorData, 'not even valid yaml but not this app\'s job to reject it');
  assert.equal(i.cloudInitNetworkConfig, 'version: 2');
});

test('validateConfigEdit treats blank/absent cloud-init fields as unset', () => {
  const i = validateConfigEdit({});
  assert.equal(i.cloudInitUserData, '');
  assert.equal(i.cloudInitVendorData, '');
  assert.equal(i.cloudInitNetworkConfig, '');
});

test('validateConfigEdit blocks the raw cloud-init.* keys from the advanced table, same as limits.*', () => {
  assert.throws(() => validateConfigEdit({ config: { 'cloud-init.user-data': '#cloud-config' } }), /Cloud-init fields/);
  assert.throws(() => validateConfigEdit({ config: { 'cloud-init.vendor-data': 'x' } }), /Cloud-init fields/);
  assert.throws(() => validateConfigEdit({ config: { 'cloud-init.network-config': 'x' } }), /Cloud-init fields/);
});

test('mergeConfig sets/unsets cloud-init keys the same way it does limits.*', () => {
  const withValue = mergeConfig({}, { cloudInitUserData: '#cloud-config\nruncmd:\n  - echo hi' });
  assert.equal(withValue['cloud-init.user-data'], '#cloud-config\nruncmd:\n  - echo hi');
  const cleared = mergeConfig({ 'cloud-init.user-data': '#cloud-config' }, { cloudInitUserData: '' });
  assert.equal('cloud-init.user-data' in cleared, false);
});

test('mergeConfig preserves cloud-init keys against the advanced-table reconciliation loop, same as limits.*', () => {
  // Without CLOUD_INIT_KEYS in that loop's exclusion list, a save that doesn't touch the
  // advanced table would silently wipe cloud-init.user-data — the same bug class the
  // curated cpu/memory keys are already protected against.
  const current = { 'cloud-init.user-data': '#cloud-config\npackages:\n  - htop', 'boot.autostart': 'true' };
  const next = mergeConfig(current, { cloudInitUserData: current['cloud-init.user-data'], config: { 'boot.autostart': 'true' } });
  assert.equal(next['cloud-init.user-data'], current['cloud-init.user-data']);
});

test('restartRequired never fires for a changed cloud-init key — cloud-init only runs on first boot, a restart cannot re-apply it', () => {
  assert.equal(restartRequired({ type: 'virtual-machine', running: true, changed: ['cloud-init.user-data'] }), false);
  assert.equal(restartRequired({ type: 'container', running: true, changed: ['cloud-init.user-data', 'cloud-init.network-config'] }), false);
});

test('mergeConfig sets/unsets curated and preserves protected keys', () => {
  const current = { 'limits.cpu': '1', 'volatile.uuid': 'abc', 'image.os': 'debian', 'boot.autostart': 'false' };
  const next = mergeConfig(current, { cpu: '4', memory: '', config: { 'boot.autostart': 'true' } });
  assert.equal(next['limits.cpu'], '4');
  assert.equal('limits.memory' in next, false);
  assert.equal(next['volatile.uuid'], 'abc');   // protected preserved
  assert.equal(next['image.os'], 'debian');     // protected preserved
  assert.equal(next['boot.autostart'], 'true'); // advanced edited
});

test('mergeConfig removes editable keys absent from the desired set', () => {
  const current = { 'boot.autostart': 'true', 'limits.processes': '100' };
  const next = mergeConfig(current, { cpu: '', memory: '', config: { 'boot.autostart': 'true' } });
  assert.equal(next['boot.autostart'], 'true');
  assert.equal('limits.processes' in next, false); // dropped
});

test('changedKeys reports adds, edits, removes', () => {
  const changed = changedKeys({ a: '1', b: '2' }, { a: '1', b: '3', c: '4' });
  assert.deepEqual(changed.sort(), ['b', 'c']);
});

test('restartRequired only for running VM limit changes', () => {
  assert.equal(restartRequired({ type: 'virtual-machine', running: true, changed: ['limits.memory'] }), true);
  assert.equal(restartRequired({ type: 'container', running: true, changed: ['limits.memory'] }), false);
  assert.equal(restartRequired({ type: 'virtual-machine', running: false, changed: ['limits.cpu'] }), false);
  assert.equal(restartRequired({ type: 'virtual-machine', running: true, changed: ['boot.autostart'] }), false);
});

test('validateDiskSize accepts a valid size, blank (unlimited), and rejects garbage', () => {
  assert.deepEqual(validateDiskSize('20GiB'), { ok: true, size: '20GiB' });
  assert.deepEqual(validateDiskSize(''), { ok: true, size: '' });
  assert.deepEqual(validateDiskSize(null), { ok: true, size: '' });
  assert.deepEqual(validateDiskSize(undefined), { ok: true, size: '' });
  const bad = validateDiskSize('not-a-size');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /invalid size/);
});

test('validateDiskSize does NOT enforce grow-only — an instance disk quota can shrink, unlike a storage pool size', () => {
  assert.deepEqual(validateDiskSize('1GiB'), { ok: true, size: '1GiB' });
});
