import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInventory, serializeInventory, inventoryNames } from '../lib/inventory.js';

const SAMPLE = `# top comment
[ubuntu_servers]
# hosts below
192.168.1.217 ansible_user=ansible

[incus:vars]
ansible_connection=community.general.incus
`;

test('round-trips comments, groups, host vars, and :vars blocks byte-exact', () => {
  assert.equal(serializeInventory(parseInventory(SAMPLE)), SAMPLE);
});

test('parses groups and host vars into structure', () => {
  const m = parseInventory(SAMPLE);
  const group = m.sections.find((s) => s.type === 'group' && s.name === 'ubuntu_servers');
  const host = group.entries.find((e) => e.type === 'host');
  assert.equal(host.name, '192.168.1.217');
  assert.deepEqual(host.vars, { ansible_user: 'ansible' });
  // :vars block is preserved as a group whose lines are all comment entries (not host-parsed)
  const varsBlock = m.sections.find((s) => s.type === 'group' && s.name === 'incus:vars');
  assert.ok(varsBlock.entries.every((e) => e.type === 'comment'));
});

test('inventoryNames returns plain groups and hosts only', () => {
  const { groups, hosts } = inventoryNames(parseInventory(SAMPLE));
  assert.deepEqual(groups, ['ubuntu_servers']); // 'incus:vars' excluded
  assert.deepEqual(hosts, ['192.168.1.217']);
});

test('adding a host then serializing includes it', () => {
  const m = parseInventory('[web]\n');
  m.sections[0].entries.push({ type: 'host', name: 'web01', vars: { ansible_host: '10.0.0.1' } });
  assert.equal(serializeInventory(m), '[web]\nweb01 ansible_host=10.0.0.1\n');
});

test('empty text yields empty model; empty model serializes to a single newline', () => {
  assert.deepEqual(parseInventory(''), { sections: [] });
  assert.equal(serializeInventory({ sections: [] }), '\n');
});
