import test from 'node:test';
import assert from 'node:assert/strict';
import { executeApprovedAction } from '../lib/executeApprovedAction.js';

test('create_snapshot calls client.createSnapshot and returns 201', async () => {
  const calls = [];
  const client = { createSnapshot: async (...args) => calls.push(args) };
  const res = await executeApprovedAction({ kind: 'create_snapshot', instance: 'web', snapshotName: 'snap1' }, client);
  assert.deepEqual(calls, [['web', 'snap1', false]]);
  assert.deepEqual(res, { status: 201, body: { ok: true, name: 'snap1', instance: 'web' } });
});

test('delete_snapshot calls client.deleteSnapshot and returns 200', async () => {
  const calls = [];
  const client = { deleteSnapshot: async (...args) => calls.push(args) };
  const res = await executeApprovedAction({ kind: 'delete_snapshot', instance: 'web', snapshot: 'snap1' }, client);
  assert.deepEqual(calls, [['web', 'snap1']]);
  assert.deepEqual(res, { status: 200, body: { ok: true, name: 'snap1', instance: 'web' } });
});

test('restore_snapshot calls client.restoreSnapshot and returns 200', async () => {
  const calls = [];
  const client = { restoreSnapshot: async (...args) => calls.push(args) };
  const res = await executeApprovedAction({ kind: 'restore_snapshot', instance: 'web', snapshot: 'snap1' }, client);
  assert.deepEqual(calls, [['web', 'snap1']]);
  assert.deepEqual(res, { status: 200, body: { ok: true, name: 'snap1', instance: 'web' } });
});

test('start/stop/restart_instance call client.instanceAction with the right verb', async () => {
  for (const kind of ['start_instance', 'stop_instance', 'restart_instance']) {
    const calls = [];
    const client = { instanceAction: async (...args) => calls.push(args) };
    const res = await executeApprovedAction({ kind, instance: 'web' }, client);
    assert.deepEqual(calls, [['web', kind.replace('_instance', '')]]);
    assert.deepEqual(res, { status: 200, body: { ok: true, name: 'web', instance: 'web' } });
  }
});

test('delete_instance stops then deletes via deleteInstanceWithStop', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({ status: 'Running' }),
    instanceAction: async (...args) => calls.push(['instanceAction', ...args]),
    deleteInstance: async (...args) => calls.push(['deleteInstance', ...args]),
  };
  const res = await executeApprovedAction({ kind: 'delete_instance', instance: 'web' }, client);
  assert.deepEqual(res, { status: 200, body: { ok: true, name: 'web' } });
  assert.ok(calls.some((c) => c[0] === 'deleteInstance'));
});

test('set_instance_profiles patches the instance profiles', async () => {
  const calls = [];
  const client = { patchInstance: async (...args) => calls.push(args) };
  const res = await executeApprovedAction({ kind: 'set_instance_profiles', instance: 'web', profiles: ['default', 'gpu'] }, client);
  assert.deepEqual(calls, [['web', { profiles: ['default', 'gpu'] }]]);
  assert.deepEqual(res, { status: 200, body: { ok: true, name: 'web' } });
});

test('update_instance_config re-fetches the instance, merges the intent, and PUTs the full instance', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({ architecture: 'x86_64', config: { 'limits.cpu': '2' }, devices: { root: { type: 'disk' } }, ephemeral: false, profiles: ['default'], description: 'old' }),
    putInstance: async (...args) => calls.push(args),
  };
  const res = await executeApprovedAction({ kind: 'update_instance_config', instance: 'web', intent: { cpu: '4' } }, client);
  assert.equal(calls[0][0], 'web');
  assert.equal(calls[0][1].config['limits.cpu'], '4');
  assert.equal(calls[0][1].description, 'old'); // 'description' not in intent -> preserved
  assert.deepEqual(res, { status: 200, body: { ok: true, name: 'web' } });
});

test('update_instance_config uses the intent\'s description when provided', async () => {
  const client = {
    getInstance: async () => ({ architecture: 'x86_64', config: {}, devices: {}, ephemeral: false, profiles: [], description: 'old' }),
    putInstance: async (name, body) => { client.captured = body; },
  };
  await executeApprovedAction({ kind: 'update_instance_config', instance: 'web', intent: { description: 'new desc' } }, client);
  assert.equal(client.captured.description, 'new desc');
});

test('create_network delegates to createNetworkWithRollback-equivalent client calls and returns 201', async () => {
  const calls = [];
  const client = {
    createNetwork: async (...args) => calls.push(['createNetwork', ...args]),
  };
  const res = await executeApprovedAction({ kind: 'create_network', spec: { type: 'bridge', name: 'br0', description: 'd', values: { ipv4_address: '10.0.0.1/24' } }, perMember: [] }, client);
  assert.deepEqual(res, { status: 201, body: { ok: true, name: 'br0' } });
  assert.ok(calls.length > 0);
});

test('create_storage_pool delegates and returns 201', async () => {
  const calls = [];
  const client = { createStoragePool: async (...args) => calls.push(['createStoragePool', ...args]) };
  const res = await executeApprovedAction({ kind: 'create_storage_pool', spec: { driver: 'dir', name: 'pool0', description: '', values: {} }, perMember: [] }, client);
  assert.deepEqual(res, { status: 201, body: { ok: true, name: 'pool0' } });
  assert.ok(calls.length > 0);
});

test('move_instance calls client.moveInstance and keeps a cold move cold', async () => {
  const calls = [];
  const client = { moveInstance: async (...args) => calls.push(args) };
  const res = await executeApprovedAction({ kind: 'move_instance', instance: 'web', target: 'node-b', live: false }, client);
  assert.deepEqual(calls, [['web', 'node-b', false]]);
  assert.deepEqual(res, { status: 200, body: { ok: true, name: 'web' } });
});

test('evacuate_member and restore_member call updateClusterMemberState with the matching action', async () => {
  const calls = [];
  const client = { updateClusterMemberState: async (...args) => calls.push(args) };
  await executeApprovedAction({ kind: 'evacuate_member', member: 'node-b' }, client);
  await executeApprovedAction({ kind: 'restore_member', member: 'node-b' }, client);
  assert.deepEqual(calls, [['node-b', 'evacuate'], ['node-b', 'restore']]);
});

test('create_profile validates the intent and creates the profile with built devices', async () => {
  const calls = [];
  const client = { createProfile: async (body) => calls.push(body) };
  const res = await executeApprovedAction({ kind: 'create_profile', spec: { name: 'gpu-profile', description: 'GPU profile', cpu: '2', memory: '2GiB', devices: [] } }, client);
  assert.deepEqual(res, { status: 201, body: { ok: true, name: 'gpu-profile' } });
  assert.equal(calls[0].name, 'gpu-profile');
  assert.equal(calls[0].description, 'GPU profile');
});

test('unrecognized kind (including create_instance) falls through to client.createInstance', async () => {
  const calls = [];
  const client = { createInstance: async (...args) => calls.push(args) };
  const res = await executeApprovedAction({ kind: 'create_instance', spec: { name: 'web2' }, target: 'node-a' }, client);
  assert.deepEqual(calls, [[{ name: 'web2' }, 'node-a']]);
  assert.deepEqual(res, { status: 201, body: { ok: true, name: 'web2' } });
});
