import test from 'node:test';
import assert from 'node:assert/strict';
import { createStoragePoolWithRollback } from '../lib/createStoragePoolAction.js';

test('createStoragePoolWithRollback calls createStoragePool once with no target for a non-clustered call', async () => {
  const calls = [];
  const client = {
    createStoragePool: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); },
  };
  await createStoragePoolWithRollback(client, 'dir', 'pool-jarvis', { description: 'test' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['create', null, { name: 'pool-jarvis', driver: 'dir', config: {}, description: 'test' }]);
});

test('createStoragePoolWithRollback rolls back (deletes) when the create step fails', async () => {
  const calls = [];
  const client = {
    createStoragePool: async () => { calls.push('create'); throw Object.assign(new Error('boom'), { statusCode: 400, expose: true }); },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); },
  };
  await assert.rejects(() => createStoragePoolWithRollback(client, 'dir', 'pool-jarvis', {}), /boom/);
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'delete' && c[1] === 'pool-jarvis'));
});

test('createStoragePoolWithRollback issues per-member pending calls then a final call when perMember is supplied', async () => {
  const calls = [];
  const client = {
    createStoragePool: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); },
  };
  const perMember = [{ target: 'node1', values: { source: '/dev/sdb' } }, { target: 'node2', values: { source: '/dev/sdc' } }];
  await createStoragePoolWithRollback(client, 'btrfs', 'p', {}, perMember);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.deepEqual(creates.map((c) => c[1]), ['node1', 'node2', null]);
  assert.equal(creates[0][2].config.source, '/dev/sdb');
  assert.equal(creates[1][2].config.source, '/dev/sdc');
});

test('createStoragePoolWithRollback with an empty perMember array behaves exactly as before (single call, no target)', async () => {
  const calls = [];
  const client = {
    createStoragePool: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteStoragePool: async (name) => { calls.push(['delete', name]); },
  };
  await createStoragePoolWithRollback(client, 'dir', 'pool-jarvis', { description: 'test' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['create', null, { name: 'pool-jarvis', driver: 'dir', config: {}, description: 'test' }]);
});
