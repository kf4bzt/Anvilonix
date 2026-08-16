import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDirective } from '../lib/assistantDirective.js';

test('no fenced block at all returns the reply unchanged with a null directive', () => {
  const result = parseDirective('Here is a plain answer with no directive.');
  assert.equal(result.directive, null);
  assert.equal(result.visibleText, 'Here is a plain answer with no directive.');
});

test('a valid list_instances read directive is parsed and stripped from the visible text', () => {
  const reply = 'Let me check that for you.\n```jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_instances', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Let me check that for you.');
});

test('a valid get_instance read directive is parsed', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"get_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'get_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, '');
});

test('a valid create_instance write directive is parsed, with visible prose preserved alongside it', () => {
  const reply = 'I can create that for you — please review the proposal.\n```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"images:debian/12","profiles":["default"]}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_instance', server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'images:debian/12', profiles: ['default'] } });
  assert.equal(result.visibleText, 'I can create that for you — please review the proposal.');
});

test('a create_instance directive missing both image and imageFingerprint is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container"}}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('a create_instance directive with a target member is parsed', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","target":"node1"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_instance', server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'i', target: 'node1' } });
});

test('a create_instance directive can include cloud-init fields, so Jarvis can propose a ready-to-boot VM or container', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"virtual-machine","image":"i","cloudInitUserData":"#cloud-config\\npackages:\\n  - htop"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_instance', server: 'tardis-lab', spec: { name: 'myapp', type: 'virtual-machine', image: 'i', cloudInitUserData: '#cloud-config\npackages:\n  - htop' } });
});

test('a create_instance directive with a non-string cloud-init field is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","cloudInitNetworkConfig":2}}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a create_instance spec with a non-string or empty target field is invalid', () => {
  const numReply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","target":1}}\n```';
  assert.equal(parseDirective(numReply).directive, null);
  const emptyReply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","target":""}}\n```';
  assert.equal(parseDirective(emptyReply).directive, null);
});

test('an unknown tool name is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"delete_everything","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('malformed JSON inside the fence is treated as no directive, and the invalid fence is still stripped from visible text', () => {
  const reply = 'Sure, one moment.\n```jarvis-action\nthis is not valid json {{{\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
  assert.equal(result.visibleText, 'Sure, one moment.');
});

test('a create_instance spec with a non-array profiles field is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","profiles":"default"}}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('a create_instance spec with a non-string element in profiles is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","profiles":[1,2,3]}}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('a create_instance spec with a non-string cpu or memory field is invalid', () => {
  const cpuReply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","cpu":2}}\n```';
  assert.equal(parseDirective(cpuReply).directive, null);
  const memReply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","memory":512}}\n```';
  assert.equal(parseDirective(memReply).directive, null);
});

test('a fenced ```json block (instead of ```jarvis-action) is still recognized as a valid directive', () => {
  const reply = 'Here you go.\n```json\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_instances', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Here you go.');
});

test('a fenced ```json block whose content does not match a known directive shape is stripped but yields no directive', () => {
  const reply = 'Example config:\n```json\n{"foo":"bar"}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
  assert.equal(result.visibleText, 'Example config:');
});

test('a valid create_snapshot write directive with an explicit name is parsed', () => {
  const reply = 'Snapshotting now.\n```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":"before-upgrade"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_snapshot', server: 'tardis-lab', instance: 'myapp', spec: { name: 'before-upgrade' } });
  assert.equal(result.visibleText, 'Snapshotting now.');
});

test('a create_snapshot directive with no spec.name (or no spec at all) is valid, with an empty spec object', () => {
  const withEmptySpec = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{}}\n```';
  assert.deepEqual(parseDirective(withEmptySpec).directive, { type: 'write', tool: 'create_snapshot', server: 'tardis-lab', instance: 'myapp', spec: {} });
  const withNoSpec = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp"}\n```';
  assert.deepEqual(parseDirective(withNoSpec).directive, { type: 'write', tool: 'create_snapshot', server: 'tardis-lab', instance: 'myapp', spec: {} });
});

test('a create_snapshot directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"create_snapshot","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});

test('a create_snapshot spec with a non-string name is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":42}}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a create_snapshot directive with unrecognized extra spec keys strips them, keeping only name', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_snapshot","server":"tardis-lab","instance":"myapp","spec":{"name":"before-upgrade","stateful":true,"bogus":"x"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { name: 'before-upgrade' });
});

test('a valid delete_snapshot write directive is parsed', () => {
  const reply = 'I can remove that.\n```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'delete_snapshot', server: 'tardis-lab', instance: 'myapp', snapshot: 'before-upgrade' });
  assert.equal(result.visibleText, 'I can remove that.');
});

test('a delete_snapshot directive missing server, instance, or snapshot is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"delete_snapshot","instance":"myapp","snapshot":"before-upgrade"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","snapshot":"before-upgrade"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
  const noSnapshot = '```jarvis-action\n{"type":"write","tool":"delete_snapshot","server":"tardis-lab","instance":"myapp"}\n```';
  assert.equal(parseDirective(noSnapshot).directive, null);
});

test('a valid restore_snapshot write directive is parsed', () => {
  const reply = 'I can restore that.\n```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","instance":"myapp","snapshot":"before-upgrade"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'restore_snapshot', server: 'tardis-lab', instance: 'myapp', snapshot: 'before-upgrade' });
  assert.equal(result.visibleText, 'I can restore that.');
});

test('a restore_snapshot directive missing server, instance, or snapshot is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"restore_snapshot","instance":"myapp","snapshot":"before-upgrade"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","snapshot":"before-upgrade"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
  const noSnapshot = '```jarvis-action\n{"type":"write","tool":"restore_snapshot","server":"tardis-lab","instance":"myapp"}\n```';
  assert.equal(parseDirective(noSnapshot).directive, null);
});

test('a valid list_snapshots read directive is parsed', () => {
  const reply = 'Checking now.\n```jarvis-action\n{"type":"read","tool":"list_snapshots","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_snapshots', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'Checking now.');
});

test('a list_snapshots directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"read","tool":"list_snapshots","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"read","tool":"list_snapshots","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});

test('a valid start_instance write directive is parsed', () => {
  const reply = 'Starting it up.\n```jarvis-action\n{"type":"write","tool":"start_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'start_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'Starting it up.');
});

test('a start_instance directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"start_instance","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"start_instance","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});

test('a valid stop_instance write directive is parsed', () => {
  const reply = 'Stopping it.\n```jarvis-action\n{"type":"write","tool":"stop_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'stop_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'Stopping it.');
});

test('a stop_instance directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"stop_instance","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"stop_instance","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});

test('a valid restart_instance write directive is parsed', () => {
  const reply = 'Restarting it.\n```jarvis-action\n{"type":"write","tool":"restart_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'restart_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'Restarting it.');
});

test('a restart_instance directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"restart_instance","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"restart_instance","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});

test('a valid delete_instance write directive is parsed', () => {
  const reply = 'I will remove it.\n```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'delete_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, 'I will remove it.');
});

test('a delete_instance directive missing server or instance is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"delete_instance","instance":"myapp"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"delete_instance","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
});

test('a valid list_images read directive is parsed', () => {
  const reply = 'Checking images.\n```jarvis-action\n{"type":"read","tool":"list_images","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_images', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking images.');
});

test('a list_images directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_images"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a valid search_remote_images read directive is parsed', () => {
  const reply = 'Searching now.\n```jarvis-action\n{"type":"read","tool":"search_remote_images","server":"tardis-lab","query":"ubuntu"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'search_remote_images', server: 'tardis-lab', query: 'ubuntu' });
  assert.equal(result.visibleText, 'Searching now.');
});

test('a search_remote_images directive missing server or query is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"read","tool":"search_remote_images","query":"ubuntu"}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noQuery = '```jarvis-action\n{"type":"read","tool":"search_remote_images","server":"tardis-lab"}\n```';
  assert.equal(parseDirective(noQuery).directive, null);
  const emptyQuery = '```jarvis-action\n{"type":"read","tool":"search_remote_images","server":"tardis-lab","query":""}\n```';
  assert.equal(parseDirective(emptyQuery).directive, null);
});

test('a valid list_cluster_members read directive is parsed', () => {
  const reply = 'Checking cluster.\n```jarvis-action\n{"type":"read","tool":"list_cluster_members","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_cluster_members', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking cluster.');
});

test('a list_cluster_members directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_cluster_members"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a valid list_alerts read directive is parsed', () => {
  const reply = 'Checking alerts.\n```jarvis-action\n{"type":"read","tool":"list_alerts","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_alerts', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking alerts.');
});

test('a list_alerts directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_alerts"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a valid list_networks read directive is parsed', () => {
  const reply = 'Checking networks.\n```jarvis-action\n{"type":"read","tool":"list_networks","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_networks', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking networks.');
});

test('a list_networks directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_networks"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a valid list_storage_pools read directive is parsed', () => {
  const reply = 'Checking pools.\n```jarvis-action\n{"type":"read","tool":"list_storage_pools","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_storage_pools', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking pools.');
});

test('a list_storage_pools directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_storage_pools"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a valid list_profiles read directive is parsed', () => {
  const reply = 'Checking profiles.\n```jarvis-action\n{"type":"read","tool":"list_profiles","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_profiles', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Checking profiles.');
});

test('a list_profiles directive missing server is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"list_profiles"}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a valid set_instance_profiles write directive is parsed', () => {
  const reply = 'I will set that.\n```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["default","high-cpu"]}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'set_instance_profiles', server: 'tardis-lab', instance: 'myapp', profiles: ['default', 'high-cpu'] });
  assert.equal(result.visibleText, 'I will set that.');
});

test('a set_instance_profiles directive missing server or instance, or with an invalid profiles array, is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","instance":"myapp","profiles":["default"]}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noInstance = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","profiles":["default"]}\n```';
  assert.equal(parseDirective(noInstance).directive, null);
  const notArray = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":"default"}\n```';
  assert.equal(parseDirective(notArray).directive, null);
  const empty = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":[]}\n```';
  assert.equal(parseDirective(empty).directive, null);
  const badElement = '```jarvis-action\n{"type":"write","tool":"set_instance_profiles","server":"tardis-lab","instance":"myapp","profiles":["default",1]}\n```';
  assert.equal(parseDirective(badElement).directive, null);
});

test('a valid create_network write directive is parsed', () => {
  const reply = 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis","description":"","values":{}}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_network', server: 'tardis-lab', spec: { type: 'bridge', name: 'br-jarvis', description: '', values: {}, perMember: {} } });
  assert.equal(result.visibleText, 'I can create that.');
});

test('a create_network directive with an unknown type, missing server, or missing spec.name is invalid', () => {
  const badType = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"vxlan","name":"br-jarvis"}}\n```';
  assert.equal(parseDirective(badType).directive, null);
  const noServer = '```jarvis-action\n{"type":"write","tool":"create_network","spec":{"type":"bridge","name":"br-jarvis"}}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noName = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge"}}\n```';
  assert.equal(parseDirective(noName).directive, null);
});

test('a create_network directive defaults description to empty string and values to {} when omitted', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br-jarvis"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { type: 'bridge', name: 'br-jarvis', description: '', values: {}, perMember: {} });
});

test('a valid create_storage_pool write directive is parsed', () => {
  const reply = 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"pool-jarvis","description":"","values":{}}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_storage_pool', server: 'tardis-lab', spec: { driver: 'dir', name: 'pool-jarvis', description: '', values: {}, perMember: {} } });
  assert.equal(result.visibleText, 'I can create that.');
});

test('a create_storage_pool directive with an unknown driver, missing server, or missing spec.name is invalid', () => {
  const badDriver = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"unknowndriver","name":"pool-jarvis"}}\n```';
  assert.equal(parseDirective(badDriver).directive, null);
  const noServer = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","spec":{"driver":"dir","name":"pool-jarvis"}}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noName = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir"}}\n```';
  assert.equal(parseDirective(noName).directive, null);
});

test('a create_storage_pool directive defaults description to empty string and values to {} when omitted', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"pool-jarvis"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { driver: 'dir', name: 'pool-jarvis', description: '', values: {}, perMember: {} });
});

test('a valid create_profile write directive is parsed', () => {
  const reply = 'I can create that.\n```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu","description":"","cpu":"4","memory":"","config":{},"devices":[]}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_profile', server: 'tardis-lab', spec: { name: 'high-cpu', description: '', cpu: '4', memory: '', cloudInitUserData: '', cloudInitVendorData: '', cloudInitNetworkConfig: '', config: {}, devices: [] } });
  assert.equal(result.visibleText, 'I can create that.');
});

test('a create_profile directive missing server or spec.name is invalid', () => {
  const noServer = '```jarvis-action\n{"type":"write","tool":"create_profile","spec":{"name":"high-cpu"}}\n```';
  assert.equal(parseDirective(noServer).directive, null);
  const noName = '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{}}\n```';
  assert.equal(parseDirective(noName).directive, null);
});

test('a create_profile directive defaults description/cpu/memory to empty strings and config/devices to {}/[] when omitted', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { name: 'high-cpu', description: '', cpu: '', memory: '', cloudInitUserData: '', cloudInitVendorData: '', cloudInitNetworkConfig: '', config: {}, devices: [] });
});

test('a create_profile directive with a non-array devices field is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu","devices":"nic"}}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a create_profile directive can include cloud-init fields, so a profile can carry a reusable cloud-init setup for both containers and VMs', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"cloudinit-base","cloudInitUserData":"#cloud-config\\npackages:\\n  - htop","cloudInitNetworkConfig":"version: 2"}}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive.spec.cloudInitUserData, '#cloud-config\npackages:\n  - htop');
  assert.equal(result.directive.spec.cloudInitNetworkConfig, 'version: 2');
  assert.equal(result.directive.spec.cloudInitVendorData, ''); // defaulted, not omitted — same as cpu/memory
});

test('a create_profile directive with a non-string cloud-init field is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_profile","server":"tardis-lab","spec":{"name":"high-cpu","cloudInitUserData":5}}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('a create_network directive with a valid spec.perMember map is parsed, preserved as-is', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"macvlan","name":"mv0","values":{},"perMember":{"node1":{"parent":"eth0"},"node2":{"parent":"eth1"}}}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec.perMember, { node1: { parent: 'eth0' }, node2: { parent: 'eth1' } });
});

test('a create_network directive with no spec.perMember defaults to {}', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br0"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec.perMember, {});
});

test('a create_network directive with a malformed spec.perMember is invalid', () => {
  const notObject = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br0","perMember":"node1"}}\n```';
  assert.equal(parseDirective(notObject).directive, null);
  const memberValueNotObject = '```jarvis-action\n{"type":"write","tool":"create_network","server":"tardis-lab","spec":{"type":"bridge","name":"br0","perMember":{"node1":"eth0"}}}\n```';
  assert.equal(parseDirective(memberValueNotObject).directive, null);
});

test('a create_storage_pool directive with a valid spec.perMember map is parsed, preserved as-is', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"btrfs","name":"p","values":{},"perMember":{"node1":{"source":"/dev/sdb"}}}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec.perMember, { node1: { source: '/dev/sdb' } });
});

test('a create_storage_pool directive with no spec.perMember defaults to {}', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"p"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec.perMember, {});
});

test('a create_storage_pool directive with a malformed spec.perMember is invalid', () => {
  const notObject = '```jarvis-action\n{"type":"write","tool":"create_storage_pool","server":"tardis-lab","spec":{"driver":"dir","name":"p","perMember":["a"]}}\n```';
  assert.equal(parseDirective(notObject).directive, null);
});

test('a valid update_instance_config directive with only memory specified is parsed, leaving cpu/description out entirely', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"memory":"1GiB"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'update_instance_config', server: 'tardis-lab', instance: 'myapp', spec: { memory: '1GiB' } });
});

test('a valid update_instance_config directive with cpu, memory, and description is parsed', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"cpu":"2","memory":"2GiB","description":"prod web"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { cpu: '2', memory: '2GiB', description: 'prod web' });
});

test('an update_instance_config directive with an empty spec (nothing to change) is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{}}\n```';
  assert.equal(parseDirective(reply).directive, null);
});

test('an update_instance_config directive with a non-string cpu/memory/description field is invalid', () => {
  assert.equal(parseDirective('```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"cpu":2}}\n```').directive, null);
  assert.equal(parseDirective('```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"memory":1024}}\n```').directive, null);
  assert.equal(parseDirective('```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"description":5}}\n```').directive, null);
});

test('an update_instance_config directive allows an explicit empty-string memory/cpu (removing a limit)', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"memory":""}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { memory: '' });
});

test('an update_instance_config directive with only a cloud-init field specified is valid — a proposal doesn\'t need cpu/memory/description to be present', () => {
  // Regression: the "at least one curated field present" guard originally only checked
  // cpu/memory/description, so a directive proposing ONLY a cloud-init change (no other
  // field touched) was silently rejected as if the spec were empty.
  const reply = '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"cloudInitUserData":"#cloud-config\\npackages:\\n  - htop"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { cloudInitUserData: '#cloud-config\npackages:\n  - htop' });
});

test('an update_instance_config directive can include all three cloud-init fields alongside cpu/memory', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"cpu":"2","cloudInitUserData":"#cloud-config","cloudInitVendorData":"v","cloudInitNetworkConfig":"version: 2"}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive.spec, { cpu: '2', cloudInitUserData: '#cloud-config', cloudInitVendorData: 'v', cloudInitNetworkConfig: 'version: 2' });
});

test('an update_instance_config directive with a non-string cloud-init field is invalid', () => {
  assert.equal(parseDirective('```jarvis-action\n{"type":"write","tool":"update_instance_config","server":"tardis-lab","instance":"myapp","spec":{"cloudInitUserData":123}}\n```').directive, null);
});
