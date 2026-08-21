import test from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_DEFS, TOOL_DEFS_BY_NAME, jsonSchemaForTool } from '../lib/assistantTools.js';
import { WRITE_TOOL_KINDS } from '../lib/assistantDirective.js';

const READ_TOOL_NAMES = [
  'list_instances', 'get_instance', 'list_snapshots', 'list_images', 'search_remote_images',
  'list_cluster_members', 'list_networks', 'list_storage_pools', 'list_profiles',
  'get_confidence', 'list_alerts', 'get_updates', 'get_backups',
];

test('every read tool used by executeReadTool has a matching read TOOL_DEFS entry', () => {
  for (const name of READ_TOOL_NAMES) {
    const def = TOOL_DEFS_BY_NAME.get(name);
    assert.ok(def, `missing TOOL_DEFS entry for read tool "${name}"`);
    assert.equal(def.kind, 'read');
  }
});

test('every WRITE_TOOL_KINDS entry has a matching write TOOL_DEFS entry', () => {
  for (const name of WRITE_TOOL_KINDS) {
    const def = TOOL_DEFS_BY_NAME.get(name);
    assert.ok(def, `missing TOOL_DEFS entry for write tool "${name}"`);
    assert.equal(def.kind, 'write');
  }
});

test('TOOL_DEFS has no extra tools beyond the known read+write set', () => {
  const known = new Set([...READ_TOOL_NAMES, ...WRITE_TOOL_KINDS]);
  for (const def of TOOL_DEFS) assert.ok(known.has(def.name), `unexpected tool "${def.name}"`);
  assert.equal(TOOL_DEFS.length, known.size);
});

test('every tool def has a non-empty description and an object-typed parameters schema', () => {
  for (const def of TOOL_DEFS) {
    assert.ok(typeof def.description === 'string' && def.description.length > 0, `${def.name} missing description`);
    assert.equal(def.parameters.type, 'object');
  }
});

test('jsonSchemaForTool returns the parameters object for a known tool, undefined for unknown', () => {
  assert.equal(jsonSchemaForTool('list_instances'), TOOL_DEFS_BY_NAME.get('list_instances').parameters);
  assert.equal(jsonSchemaForTool('does_not_exist'), undefined);
});

test('read tools that take an instance require both server and instance', () => {
  for (const name of ['get_instance', 'list_snapshots', 'get_backups']) {
    const def = TOOL_DEFS_BY_NAME.get(name);
    assert.deepEqual(def.parameters.required, ['server', 'instance']);
  }
});

test('search_remote_images requires server and query', () => {
  const def = TOOL_DEFS_BY_NAME.get('search_remote_images');
  assert.deepEqual(def.parameters.required, ['server', 'query']);
});

test('create_instance requires server and spec; spec requires name and type with a container/virtual-machine enum', () => {
  const def = TOOL_DEFS_BY_NAME.get('create_instance');
  assert.deepEqual(def.parameters.required, ['server', 'spec']);
  const spec = def.parameters.properties.spec;
  assert.deepEqual(spec.required, ['name', 'type']);
  assert.deepEqual(spec.properties.type.enum, ['container', 'virtual-machine']);
});

test('create_instance\'s devices property matches create_profile\'s shape', () => {
  const instanceDevices = TOOL_DEFS_BY_NAME.get('create_instance').parameters.properties.spec.properties.devices;
  const profileDevices = TOOL_DEFS_BY_NAME.get('create_profile').parameters.properties.spec.properties.devices;
  assert.equal(instanceDevices.type, 'array');
  assert.deepEqual(instanceDevices.items, profileDevices.items);
});

test('set_instance_profiles requires a non-empty profiles array', () => {
  const def = TOOL_DEFS_BY_NAME.get('set_instance_profiles');
  assert.deepEqual(def.parameters.required, ['server', 'instance', 'profiles']);
  assert.equal(def.parameters.properties.profiles.minItems, 1);
});

test('update_instance_config requires spec with at least one property', () => {
  const def = TOOL_DEFS_BY_NAME.get('update_instance_config');
  assert.deepEqual(def.parameters.required, ['server', 'instance', 'spec']);
  assert.equal(def.parameters.properties.spec.minProperties, 1);
});

test('create_network and create_storage_pool enums match NETWORK_TYPES/POOL_DRIVERS', () => {
  const net = TOOL_DEFS_BY_NAME.get('create_network');
  assert.deepEqual(net.parameters.properties.spec.properties.type.enum, ['bridge', 'ovn', 'macvlan', 'physical']);
  const pool = TOOL_DEFS_BY_NAME.get('create_storage_pool');
  assert.deepEqual(pool.parameters.properties.spec.properties.driver.enum, ['dir', 'nfs', 'btrfs', 'zfs', 'lvm', 'ceph']);
});

test('no tool schema uses oneOf or $ref, to stay inside every provider\'s accepted JSON-Schema dialect', () => {
  const seen = JSON.stringify(TOOL_DEFS.map((t) => t.parameters));
  assert.ok(!seen.includes('oneOf'));
  assert.ok(!seen.includes('$ref'));
});
