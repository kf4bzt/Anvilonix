import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJoinToken } from '../lib/clusterToken.js';

test('buildJoinToken base64-encodes the operation metadata struct (matches `incus cluster add`)', () => {
  const op = { status_code: 200, metadata: { server_name: 'n2', fingerprint: 'fp', addresses: ['1.2.3.4:8443'], secret: 's', expires_at: 'T' } };
  const token = buildJoinToken(op);
  const decoded = JSON.parse(Buffer.from(token, 'base64').toString('utf8'));
  assert.deepEqual(decoded, op.metadata);
});

test('buildJoinToken returns null when metadata is missing', () => {
  assert.equal(buildJoinToken({}), null);
  assert.equal(buildJoinToken(null), null);
  assert.equal(buildJoinToken({ join_token: 'x' }), null);
});
