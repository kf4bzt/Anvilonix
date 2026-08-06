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
