import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CURATED_KEYS, validateConfigEdit, mergeConfig, changedKeys, restartRequired,
} from '../lib/instanceConfig.js';

test('CURATED_KEYS are the two limits', () => {
  assert.deepEqual(CURATED_KEYS, ['limits.cpu', 'limits.memory']);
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
