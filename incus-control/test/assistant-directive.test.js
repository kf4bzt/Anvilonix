import test from 'node:test';
import assert from 'node:assert/strict';
import { validateToolCall } from '../lib/assistantDirective.js';

test('an unknown tool name is invalid', () => {
  assert.equal(validateToolCall('delete_everything', { server: 'tardis-lab' }), null);
});

test('null/non-object args degrade to no directive rather than throwing', () => {
  assert.equal(validateToolCall('list_instances', null), null);
  assert.equal(validateToolCall('list_instances', undefined), null);
  assert.equal(validateToolCall('list_instances', 'not an object'), null);
});

test('a valid list_instances read call is validated', () => {
  assert.deepEqual(validateToolCall('list_instances', { server: 'tardis-lab' }), { tool: 'list_instances', server: 'tardis-lab' });
});

test('list_instances missing server is invalid', () => {
  assert.equal(validateToolCall('list_instances', {}), null);
});

test('a valid get_instance read call is validated', () => {
  assert.deepEqual(validateToolCall('get_instance', { server: 'tardis-lab', instance: 'myapp' }), { tool: 'get_instance', server: 'tardis-lab', instance: 'myapp' });
});

test('a valid create_instance write call is validated', () => {
  const args = { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'images:debian/12', profiles: ['default'] } };
  assert.deepEqual(validateToolCall('create_instance', args), { tool: 'create_instance', server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'images:debian/12', profiles: ['default'] } });
});

test('a create_instance call missing both image and imageFingerprint is invalid', () => {
  assert.equal(validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container' } }), null);
});

test('a create_instance call with a target member is validated', () => {
  const args = { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', target: 'node1' } };
  assert.deepEqual(validateToolCall('create_instance', args), { tool: 'create_instance', server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', target: 'node1' } });
});

test('a create_instance call can include cloud-init fields, so Jarvis can propose a ready-to-boot VM or container', () => {
  const args = { server: 'tardis-lab', spec: { name: 'myapp', type: 'virtual-machine', image: 'i', cloudInitUserData: '#cloud-config\npackages:\n  - htop' } };
  assert.deepEqual(validateToolCall('create_instance', args), { tool: 'create_instance', server: 'tardis-lab', spec: { name: 'myapp', type: 'virtual-machine', image: 'i', cloudInitUserData: '#cloud-config\npackages:\n  - htop' } });
});

test('a create_instance call with a non-string cloud-init field is invalid', () => {
  assert.equal(validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', cloudInitNetworkConfig: 2 } }), null);
});

test('a create_instance spec with a non-string or empty target field is invalid', () => {
  assert.equal(validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', target: 1 } }), null);
  assert.equal(validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', target: '' } }), null);
});

test('a create_instance spec with a non-array profiles field is invalid', () => {
  assert.equal(validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', profiles: 'default' } }), null);
});

test('a create_instance spec with a non-string element in profiles is invalid', () => {
  assert.equal(validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', profiles: [1, 2, 3] } }), null);
});

test('a create_instance spec with a non-string cpu or memory field is invalid', () => {
  assert.equal(validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', cpu: 2 } }), null);
  assert.equal(validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', memory: 512 } }), null);
});

test('a create_instance call with a valid devices array passes it through unchanged', () => {
  const devices = [{ name: 'eth0', type: 'nic', values: { network: 'br0' } }];
  const args = { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', devices } };
  assert.deepEqual(validateToolCall('create_instance', args), { tool: 'create_instance', server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', devices } });
});

test('a create_instance spec with a non-array devices field is invalid', () => {
  assert.equal(validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', devices: 'nic' } }), null);
});

test('a create_instance call omitting devices produces a spec with no devices key at all (unlike create_profile\'s [] default)', () => {
  const result = validateToolCall('create_instance', { server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i' } });
  assert.equal('devices' in result.spec, false);
});

test('a valid create_snapshot write call with an explicit name is validated', () => {
  const args = { server: 'tardis-lab', instance: 'myapp', spec: { name: 'before-upgrade' } };
  assert.deepEqual(validateToolCall('create_snapshot', args), { tool: 'create_snapshot', server: 'tardis-lab', instance: 'myapp', spec: { name: 'before-upgrade' } });
});

test('a create_snapshot call with no spec.name (or no spec at all) is valid, with an empty spec object', () => {
  assert.deepEqual(validateToolCall('create_snapshot', { server: 'tardis-lab', instance: 'myapp', spec: {} }), { tool: 'create_snapshot', server: 'tardis-lab', instance: 'myapp', spec: {} });
  assert.deepEqual(validateToolCall('create_snapshot', { server: 'tardis-lab', instance: 'myapp' }), { tool: 'create_snapshot', server: 'tardis-lab', instance: 'myapp', spec: {} });
});

test('a create_snapshot call missing server or instance is invalid', () => {
  assert.equal(validateToolCall('create_snapshot', { instance: 'myapp' }), null);
  assert.equal(validateToolCall('create_snapshot', { server: 'tardis-lab' }), null);
});

test('a create_snapshot spec with a non-string name is invalid', () => {
  assert.equal(validateToolCall('create_snapshot', { server: 'tardis-lab', instance: 'myapp', spec: { name: 42 } }), null);
});

test('a create_snapshot call with unrecognized extra spec keys strips them, keeping only name', () => {
  const result = validateToolCall('create_snapshot', { server: 'tardis-lab', instance: 'myapp', spec: { name: 'before-upgrade', stateful: true, bogus: 'x' } });
  assert.deepEqual(result.spec, { name: 'before-upgrade' });
});

test('a valid delete_snapshot write call is validated', () => {
  assert.deepEqual(validateToolCall('delete_snapshot', { server: 'tardis-lab', instance: 'myapp', snapshot: 'before-upgrade' }), { tool: 'delete_snapshot', server: 'tardis-lab', instance: 'myapp', snapshot: 'before-upgrade' });
});

test('a delete_snapshot call missing server, instance, or snapshot is invalid', () => {
  assert.equal(validateToolCall('delete_snapshot', { instance: 'myapp', snapshot: 'before-upgrade' }), null);
  assert.equal(validateToolCall('delete_snapshot', { server: 'tardis-lab', snapshot: 'before-upgrade' }), null);
  assert.equal(validateToolCall('delete_snapshot', { server: 'tardis-lab', instance: 'myapp' }), null);
});

test('a valid restore_snapshot write call is validated', () => {
  assert.deepEqual(validateToolCall('restore_snapshot', { server: 'tardis-lab', instance: 'myapp', snapshot: 'before-upgrade' }), { tool: 'restore_snapshot', server: 'tardis-lab', instance: 'myapp', snapshot: 'before-upgrade' });
});

test('a restore_snapshot call missing server, instance, or snapshot is invalid', () => {
  assert.equal(validateToolCall('restore_snapshot', { instance: 'myapp', snapshot: 'before-upgrade' }), null);
  assert.equal(validateToolCall('restore_snapshot', { server: 'tardis-lab', snapshot: 'before-upgrade' }), null);
  assert.equal(validateToolCall('restore_snapshot', { server: 'tardis-lab', instance: 'myapp' }), null);
});

test('a valid list_snapshots read call is validated', () => {
  assert.deepEqual(validateToolCall('list_snapshots', { server: 'tardis-lab', instance: 'myapp' }), { tool: 'list_snapshots', server: 'tardis-lab', instance: 'myapp' });
});

test('a list_snapshots call missing server or instance is invalid', () => {
  assert.equal(validateToolCall('list_snapshots', { instance: 'myapp' }), null);
  assert.equal(validateToolCall('list_snapshots', { server: 'tardis-lab' }), null);
});

test('a valid start_instance write call is validated', () => {
  assert.deepEqual(validateToolCall('start_instance', { server: 'tardis-lab', instance: 'myapp' }), { tool: 'start_instance', server: 'tardis-lab', instance: 'myapp' });
});

test('a start_instance call missing server or instance is invalid', () => {
  assert.equal(validateToolCall('start_instance', { instance: 'myapp' }), null);
  assert.equal(validateToolCall('start_instance', { server: 'tardis-lab' }), null);
});

test('a valid stop_instance write call is validated', () => {
  assert.deepEqual(validateToolCall('stop_instance', { server: 'tardis-lab', instance: 'myapp' }), { tool: 'stop_instance', server: 'tardis-lab', instance: 'myapp' });
});

test('a stop_instance call missing server or instance is invalid', () => {
  assert.equal(validateToolCall('stop_instance', { instance: 'myapp' }), null);
  assert.equal(validateToolCall('stop_instance', { server: 'tardis-lab' }), null);
});

test('a valid restart_instance write call is validated', () => {
  assert.deepEqual(validateToolCall('restart_instance', { server: 'tardis-lab', instance: 'myapp' }), { tool: 'restart_instance', server: 'tardis-lab', instance: 'myapp' });
});

test('a restart_instance call missing server or instance is invalid', () => {
  assert.equal(validateToolCall('restart_instance', { instance: 'myapp' }), null);
  assert.equal(validateToolCall('restart_instance', { server: 'tardis-lab' }), null);
});

test('a valid delete_instance write call is validated', () => {
  assert.deepEqual(validateToolCall('delete_instance', { server: 'tardis-lab', instance: 'myapp' }), { tool: 'delete_instance', server: 'tardis-lab', instance: 'myapp' });
});

test('a delete_instance call missing server or instance is invalid', () => {
  assert.equal(validateToolCall('delete_instance', { instance: 'myapp' }), null);
  assert.equal(validateToolCall('delete_instance', { server: 'tardis-lab' }), null);
});

test('a valid list_images read call is validated', () => {
  assert.deepEqual(validateToolCall('list_images', { server: 'tardis-lab' }), { tool: 'list_images', server: 'tardis-lab' });
});

test('a list_images call missing server is invalid', () => {
  assert.equal(validateToolCall('list_images', {}), null);
});

test('a valid search_remote_images read call is validated', () => {
  assert.deepEqual(validateToolCall('search_remote_images', { server: 'tardis-lab', query: 'ubuntu' }), { tool: 'search_remote_images', server: 'tardis-lab', query: 'ubuntu' });
});

test('a search_remote_images call missing server or query is invalid', () => {
  assert.equal(validateToolCall('search_remote_images', { query: 'ubuntu' }), null);
  assert.equal(validateToolCall('search_remote_images', { server: 'tardis-lab' }), null);
  assert.equal(validateToolCall('search_remote_images', { server: 'tardis-lab', query: '' }), null);
});

test('a valid list_cluster_members read call is validated', () => {
  assert.deepEqual(validateToolCall('list_cluster_members', { server: 'tardis-lab' }), { tool: 'list_cluster_members', server: 'tardis-lab' });
});

test('a list_cluster_members call missing server is invalid', () => {
  assert.equal(validateToolCall('list_cluster_members', {}), null);
});

test('a move_instance call keeps live false unless the model explicitly sets it', () => {
  assert.deepEqual(
    validateToolCall('move_instance', { server: 'lab', instance: 'web', target: 'node-b' }),
    { tool: 'move_instance', server: 'lab', instance: 'web', target: 'node-b', live: false },
  );
  assert.equal(validateToolCall('move_instance', { server: 'lab', instance: 'web', target: 'node-b', live: true }).live, true);
  assert.equal(validateToolCall('move_instance', { server: 'lab', instance: 'web' }), null);
  assert.equal(validateToolCall('move_instance', { server: 'lab', instance: 'web', target: 'node-b', live: 'yes' }), null);
});

test('evacuate and restore member calls require a server and a member name', () => {
  assert.deepEqual(validateToolCall('evacuate_member', { server: 'lab', member: 'node-b' }), { tool: 'evacuate_member', server: 'lab', member: 'node-b' });
  assert.deepEqual(validateToolCall('restore_member', { server: 'lab', member: 'node-b' }), { tool: 'restore_member', server: 'lab', member: 'node-b' });
  assert.equal(validateToolCall('evacuate_member', { server: 'lab' }), null);
});

test('a valid list_alerts read call is validated', () => {
  assert.deepEqual(validateToolCall('list_alerts', { server: 'tardis-lab' }), { tool: 'list_alerts', server: 'tardis-lab' });
});

test('a list_alerts call missing server is invalid', () => {
  assert.equal(validateToolCall('list_alerts', {}), null);
});

test('a valid list_networks read call is validated', () => {
  assert.deepEqual(validateToolCall('list_networks', { server: 'tardis-lab' }), { tool: 'list_networks', server: 'tardis-lab' });
});

test('a list_networks call missing server is invalid', () => {
  assert.equal(validateToolCall('list_networks', {}), null);
});

test('a valid list_storage_pools read call is validated', () => {
  assert.deepEqual(validateToolCall('list_storage_pools', { server: 'tardis-lab' }), { tool: 'list_storage_pools', server: 'tardis-lab' });
});

test('a list_storage_pools call missing server is invalid', () => {
  assert.equal(validateToolCall('list_storage_pools', {}), null);
});

test('a valid list_profiles read call is validated', () => {
  assert.deepEqual(validateToolCall('list_profiles', { server: 'tardis-lab' }), { tool: 'list_profiles', server: 'tardis-lab' });
});

test('a list_profiles call missing server is invalid', () => {
  assert.equal(validateToolCall('list_profiles', {}), null);
});

test('a valid get_confidence read call is validated', () => {
  assert.deepEqual(validateToolCall('get_confidence', { server: 'tardis-lab' }), { tool: 'get_confidence', server: 'tardis-lab' });
});

test('a valid get_updates read call is validated', () => {
  assert.deepEqual(validateToolCall('get_updates', { server: 'tardis-lab' }), { tool: 'get_updates', server: 'tardis-lab' });
});

test('a valid get_backups read call is validated', () => {
  assert.deepEqual(validateToolCall('get_backups', { server: 'tardis-lab', instance: 'myapp' }), { tool: 'get_backups', server: 'tardis-lab', instance: 'myapp' });
});

test('a get_backups call missing server or instance is invalid', () => {
  assert.equal(validateToolCall('get_backups', { instance: 'myapp' }), null);
  assert.equal(validateToolCall('get_backups', { server: 'tardis-lab' }), null);
});

test('a valid set_instance_profiles write call is validated', () => {
  const args = { server: 'tardis-lab', instance: 'myapp', profiles: ['default', 'high-cpu'] };
  assert.deepEqual(validateToolCall('set_instance_profiles', args), { tool: 'set_instance_profiles', server: 'tardis-lab', instance: 'myapp', profiles: ['default', 'high-cpu'] });
});

test('a set_instance_profiles call missing server or instance, or with an invalid profiles array, is invalid', () => {
  assert.equal(validateToolCall('set_instance_profiles', { instance: 'myapp', profiles: ['default'] }), null);
  assert.equal(validateToolCall('set_instance_profiles', { server: 'tardis-lab', profiles: ['default'] }), null);
  assert.equal(validateToolCall('set_instance_profiles', { server: 'tardis-lab', instance: 'myapp', profiles: 'default' }), null);
  assert.equal(validateToolCall('set_instance_profiles', { server: 'tardis-lab', instance: 'myapp', profiles: [] }), null);
  assert.equal(validateToolCall('set_instance_profiles', { server: 'tardis-lab', instance: 'myapp', profiles: ['default', 1] }), null);
});

test('a valid create_network write call is validated', () => {
  const args = { server: 'tardis-lab', spec: { type: 'bridge', name: 'br-jarvis', description: '', values: {} } };
  assert.deepEqual(validateToolCall('create_network', args), { tool: 'create_network', server: 'tardis-lab', spec: { type: 'bridge', name: 'br-jarvis', description: '', values: {}, perMember: {} } });
});

test('a create_network call with an unknown type, missing server, or missing spec.name is invalid', () => {
  assert.equal(validateToolCall('create_network', { server: 'tardis-lab', spec: { type: 'vxlan', name: 'br-jarvis' } }), null);
  assert.equal(validateToolCall('create_network', { spec: { type: 'bridge', name: 'br-jarvis' } }), null);
  assert.equal(validateToolCall('create_network', { server: 'tardis-lab', spec: { type: 'bridge' } }), null);
});

test('a create_network call defaults description to empty string and values to {} when omitted', () => {
  const result = validateToolCall('create_network', { server: 'tardis-lab', spec: { type: 'bridge', name: 'br-jarvis' } });
  assert.deepEqual(result.spec, { type: 'bridge', name: 'br-jarvis', description: '', values: {}, perMember: {} });
});

test('a valid create_storage_pool write call is validated', () => {
  const args = { server: 'tardis-lab', spec: { driver: 'dir', name: 'pool-jarvis', description: '', values: {} } };
  assert.deepEqual(validateToolCall('create_storage_pool', args), { tool: 'create_storage_pool', server: 'tardis-lab', spec: { driver: 'dir', name: 'pool-jarvis', description: '', values: {}, perMember: {} } });
});

test('a create_storage_pool call with an unknown driver, missing server, or missing spec.name is invalid', () => {
  assert.equal(validateToolCall('create_storage_pool', { server: 'tardis-lab', spec: { driver: 'unknowndriver', name: 'pool-jarvis' } }), null);
  assert.equal(validateToolCall('create_storage_pool', { spec: { driver: 'dir', name: 'pool-jarvis' } }), null);
  assert.equal(validateToolCall('create_storage_pool', { server: 'tardis-lab', spec: { driver: 'dir' } }), null);
});

test('a create_storage_pool call defaults description to empty string and values to {} when omitted', () => {
  const result = validateToolCall('create_storage_pool', { server: 'tardis-lab', spec: { driver: 'dir', name: 'pool-jarvis' } });
  assert.deepEqual(result.spec, { driver: 'dir', name: 'pool-jarvis', description: '', values: {}, perMember: {} });
});

test('a valid create_profile write call is validated', () => {
  const args = { server: 'tardis-lab', spec: { name: 'high-cpu', description: '', cpu: '4', memory: '', config: {}, devices: [] } };
  const expected = { tool: 'create_profile', server: 'tardis-lab', spec: { name: 'high-cpu', description: '', cpu: '4', memory: '', cloudInitUserData: '', cloudInitVendorData: '', cloudInitNetworkConfig: '', config: {}, devices: [] } };
  assert.deepEqual(validateToolCall('create_profile', args), expected);
});

test('a create_profile call missing server or spec.name is invalid', () => {
  assert.equal(validateToolCall('create_profile', { spec: { name: 'high-cpu' } }), null);
  assert.equal(validateToolCall('create_profile', { server: 'tardis-lab', spec: {} }), null);
});

test('a create_profile call defaults description/cpu/memory to empty strings and config/devices to {}/[] when omitted', () => {
  const result = validateToolCall('create_profile', { server: 'tardis-lab', spec: { name: 'high-cpu' } });
  assert.deepEqual(result.spec, { name: 'high-cpu', description: '', cpu: '', memory: '', cloudInitUserData: '', cloudInitVendorData: '', cloudInitNetworkConfig: '', config: {}, devices: [] });
});

test('a create_profile call with a non-array devices field is invalid', () => {
  assert.equal(validateToolCall('create_profile', { server: 'tardis-lab', spec: { name: 'high-cpu', devices: 'nic' } }), null);
});

test('a create_profile call can include cloud-init fields, so a profile can carry a reusable cloud-init setup for both containers and VMs', () => {
  const result = validateToolCall('create_profile', { server: 'tardis-lab', spec: { name: 'cloudinit-base', cloudInitUserData: '#cloud-config\npackages:\n  - htop', cloudInitNetworkConfig: 'version: 2' } });
  assert.equal(result.spec.cloudInitUserData, '#cloud-config\npackages:\n  - htop');
  assert.equal(result.spec.cloudInitNetworkConfig, 'version: 2');
  assert.equal(result.spec.cloudInitVendorData, ''); // defaulted, not omitted — same as cpu/memory
});

test('a create_profile call with a non-string cloud-init field is invalid', () => {
  assert.equal(validateToolCall('create_profile', { server: 'tardis-lab', spec: { name: 'high-cpu', cloudInitUserData: 5 } }), null);
});

test('a create_network call with a valid spec.perMember map is validated, preserved as-is', () => {
  const args = { server: 'tardis-lab', spec: { type: 'macvlan', name: 'mv0', values: {}, perMember: { node1: { parent: 'eth0' }, node2: { parent: 'eth1' } } } };
  const result = validateToolCall('create_network', args);
  assert.deepEqual(result.spec.perMember, { node1: { parent: 'eth0' }, node2: { parent: 'eth1' } });
});

test('a create_network call with no spec.perMember defaults to {}', () => {
  const result = validateToolCall('create_network', { server: 'tardis-lab', spec: { type: 'bridge', name: 'br0' } });
  assert.deepEqual(result.spec.perMember, {});
});

test('a create_network call with a malformed spec.perMember is invalid', () => {
  assert.equal(validateToolCall('create_network', { server: 'tardis-lab', spec: { type: 'bridge', name: 'br0', perMember: 'node1' } }), null);
  assert.equal(validateToolCall('create_network', { server: 'tardis-lab', spec: { type: 'bridge', name: 'br0', perMember: { node1: 'eth0' } } }), null);
});

test('a create_storage_pool call with a valid spec.perMember map is validated, preserved as-is', () => {
  const args = { server: 'tardis-lab', spec: { driver: 'btrfs', name: 'p', values: {}, perMember: { node1: { source: '/dev/sdb' } } } };
  const result = validateToolCall('create_storage_pool', args);
  assert.deepEqual(result.spec.perMember, { node1: { source: '/dev/sdb' } });
});

test('a create_storage_pool call with no spec.perMember defaults to {}', () => {
  const result = validateToolCall('create_storage_pool', { server: 'tardis-lab', spec: { driver: 'dir', name: 'p' } });
  assert.deepEqual(result.spec.perMember, {});
});

test('a create_storage_pool call with a malformed spec.perMember is invalid', () => {
  assert.equal(validateToolCall('create_storage_pool', { server: 'tardis-lab', spec: { driver: 'dir', name: 'p', perMember: ['a'] } }), null);
});

test('a valid update_instance_config call with only memory specified is validated, leaving cpu/description out entirely', () => {
  const result = validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: { memory: '1GiB' } });
  assert.deepEqual(result, { tool: 'update_instance_config', server: 'tardis-lab', instance: 'myapp', spec: { memory: '1GiB' } });
});

test('a valid update_instance_config call with cpu, memory, and description is validated', () => {
  const result = validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: { cpu: '2', memory: '2GiB', description: 'prod web' } });
  assert.deepEqual(result.spec, { cpu: '2', memory: '2GiB', description: 'prod web' });
});

test('an update_instance_config call with an empty spec (nothing to change) is invalid', () => {
  assert.equal(validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: {} }), null);
});

test('an update_instance_config call with a non-string cpu/memory/description field is invalid', () => {
  assert.equal(validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: { cpu: 2 } }), null);
  assert.equal(validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: { memory: 1024 } }), null);
  assert.equal(validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: { description: 5 } }), null);
});

test('an update_instance_config call allows an explicit empty-string memory/cpu (removing a limit)', () => {
  const result = validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: { memory: '' } });
  assert.deepEqual(result.spec, { memory: '' });
});

test('an update_instance_config call with only a cloud-init field specified is valid — a proposal doesn\'t need cpu/memory/description to be present', () => {
  // Regression: the "at least one curated field present" guard originally only checked
  // cpu/memory/description, so a call proposing ONLY a cloud-init change (no other
  // field touched) was silently rejected as if the spec were empty.
  const result = validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: { cloudInitUserData: '#cloud-config\npackages:\n  - htop' } });
  assert.deepEqual(result.spec, { cloudInitUserData: '#cloud-config\npackages:\n  - htop' });
});

test('an update_instance_config call can include all three cloud-init fields alongside cpu/memory', () => {
  const result = validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: { cpu: '2', cloudInitUserData: '#cloud-config', cloudInitVendorData: 'v', cloudInitNetworkConfig: 'version: 2' } });
  assert.deepEqual(result.spec, { cpu: '2', cloudInitUserData: '#cloud-config', cloudInitVendorData: 'v', cloudInitNetworkConfig: 'version: 2' });
});

test('an update_instance_config call with a non-string cloud-init field is invalid', () => {
  assert.equal(validateToolCall('update_instance_config', { server: 'tardis-lab', instance: 'myapp', spec: { cloudInitUserData: 123 } }), null);
});
