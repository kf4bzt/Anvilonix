import test from 'node:test';
import assert from 'node:assert/strict';
import { createIncusClient } from '../lib/incusClient.js';
import { buildJoinToken } from '../lib/clusterToken.js';

// Regression: a join token is a long-running operation that stays "Running" until
// consumed/expired. createClusterMember must read the token from the initial async
// operation metadata and must NOT issue a /wait (which would block until expiry).
test('createClusterMember returns the op metadata without issuing /wait', async () => {
  const calls = [];
  const request = async (a) => {
    calls.push(a);
    return {
      statusCode: 200,
      json: {
        type: 'async',
        operation: '/1.0/operations/xyz',
        metadata: { id: 'xyz', class: 'token', status: 'Running', metadata: { server_name: 'n2', fingerprint: 'fp', addresses: ['1.2.3.4:8443'], secret: 's', expires_at: 'T' } },
      },
    };
  };
  const c = createIncusClient({ request });
  const op = await c.createClusterMember('n2');
  assert.equal(calls.length, 1, 'exactly one request (POST), no /wait');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/1.0/cluster/members');
  assert.ok(!calls.some((x) => String(x.path).endsWith('/wait')), 'must not call /wait');
  // and the returned op yields a real pasteable token
  const token = buildJoinToken(op);
  assert.deepEqual(JSON.parse(Buffer.from(token, 'base64').toString('utf8')).server_name, 'n2');
});

test('createClusterMember surfaces an Incus error envelope', async () => {
  const request = async () => ({ statusCode: 403, json: { type: 'error', error: 'not authorized', error_code: 403 } });
  const c = createIncusClient({ request });
  await assert.rejects(() => c.createClusterMember('n2'), /not authorized/);
});
