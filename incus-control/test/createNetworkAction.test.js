import test from 'node:test';
import assert from 'node:assert/strict';
import { createNetworkWithRollback } from '../lib/createNetworkAction.js';

test('createNetworkWithRollback calls createNetwork once with no target for a non-clustered call', async () => {
  const calls = [];
  const client = {
    createNetwork: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteNetwork: async (name) => { calls.push(['delete', name]); },
  };
  await createNetworkWithRollback(client, 'bridge', 'br-jarvis', { description: 'test' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['create', null, { name: 'br-jarvis', type: 'bridge', config: {}, description: 'test' }]);
});

test('createNetworkWithRollback rolls back (deletes) when the create step fails', async () => {
  const calls = [];
  const client = {
    createNetwork: async () => { calls.push('create'); throw Object.assign(new Error('boom'), { statusCode: 400, expose: true }); },
    deleteNetwork: async (name) => { calls.push(['delete', name]); },
  };
  await assert.rejects(() => createNetworkWithRollback(client, 'bridge', 'br-jarvis', {}), /boom/);
  assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'delete' && c[1] === 'br-jarvis'));
});

test('createNetworkWithRollback issues per-member pending calls then a final call when perMember is supplied', async () => {
  const calls = [];
  const client = {
    createNetwork: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteNetwork: async (name) => { calls.push(['delete', name]); },
  };
  const perMember = [{ target: 'node1', values: { parent: 'eth0' } }, { target: 'node2', values: { parent: 'eth1' } }];
  await createNetworkWithRollback(client, 'macvlan', 'mv0', {}, perMember);
  const creates = calls.filter((c) => c[0] === 'create');
  assert.deepEqual(creates.map((c) => c[1]), ['node1', 'node2', null]);
  assert.equal(creates[0][2].config.parent, 'eth0');
  assert.equal(creates[1][2].config.parent, 'eth1');
});

test('createNetworkWithRollback with an empty perMember array behaves exactly as before (single call, no target)', async () => {
  const calls = [];
  const client = {
    createNetwork: async (body, target) => { calls.push(['create', target || null, body]); },
    deleteNetwork: async (name) => { calls.push(['delete', name]); },
  };
  await createNetworkWithRollback(client, 'bridge', 'br-jarvis', { description: 'test' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['create', null, { name: 'br-jarvis', type: 'bridge', config: {}, description: 'test' }]);
});
