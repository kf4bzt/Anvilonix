import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJoinToken } from '../lib/clusterToken.js';

// Real Incus operation shape: token in op.metadata, camelCase keys.
const apiOp = {
  class: 'token', status: 'Running',
  metadata: { serverName: 'n2', fingerprint: 'fp', addresses: ['192.168.1.136:8443'], secret: 's', expiresAt: 'T' },
};

test('builds a snake_case, base64 token from the camelCase operation metadata', () => {
  const t = buildJoinToken(apiOp);
  const j = JSON.parse(Buffer.from(t, 'base64').toString('utf8'));
  assert.deepEqual(j, { server_name: 'n2', fingerprint: 'fp', addresses: ['192.168.1.136:8443'], secret: 's', expires_at: 'T' });
});

test('also accepts an already snake_case token struct', () => {
  const t = buildJoinToken({ server_name: 'n2', fingerprint: 'fp', addresses: ['a'], secret: 's', expires_at: 'T' });
  assert.equal(JSON.parse(Buffer.from(t, 'base64').toString('utf8')).server_name, 'n2');
});

test('returns null for non-token inputs', () => {
  assert.equal(buildJoinToken({}), null);
  assert.equal(buildJoinToken(null), null);
  assert.equal(buildJoinToken({ join_token: 'x' }), null);
  assert.equal(buildJoinToken({ metadata: { serverName: 'n' } }), null); // missing secret
});
