import test from 'node:test';
import assert from 'node:assert/strict';
import { buildJoinToken } from '../lib/clusterToken.js';

const tok = { server_name: 'n2', fingerprint: 'fp', addresses: ['1.2.3.4:8443'], secret: 's', expires_at: 'T' };

test('buildJoinToken base64-encodes the token struct — from an operation wrapper', () => {
  const t = buildJoinToken({ status_code: 100, status: 'Running', metadata: tok });
  assert.deepEqual(JSON.parse(Buffer.from(t, 'base64').toString('utf8')), tok);
});

test('buildJoinToken also accepts the token struct directly (sync-shape resilience)', () => {
  const t = buildJoinToken(tok);
  assert.deepEqual(JSON.parse(Buffer.from(t, 'base64').toString('utf8')), tok);
});

test('buildJoinToken returns null for non-token inputs', () => {
  assert.equal(buildJoinToken({}), null);
  assert.equal(buildJoinToken(null), null);
  assert.equal(buildJoinToken({ join_token: 'x' }), null);
  assert.equal(buildJoinToken({ metadata: { server_name: 'n' } }), null); // missing secret
});
