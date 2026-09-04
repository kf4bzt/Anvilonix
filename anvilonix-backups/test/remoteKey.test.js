import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteDir, remoteKey, parseRemoteKey } from '../lib/remoteKey.js';

test('remoteDir/remoteKey match the established sourceId/instance/backup.tar.gz shape', () => {
  assert.equal(remoteDir('src-1', 'web-01'), 'src-1/web-01/');
  assert.equal(remoteKey('src-1', 'web-01', 'backup-1'), 'src-1/web-01/backup-1.tar.gz');
});

test('parseRemoteKey inverts remoteKey', () => {
  assert.deepEqual(parseRemoteKey('src-1/web-01/backup-1.tar.gz'), { sourceId: 'src-1', instance: 'web-01', name: 'backup-1' });
  assert.deepEqual(parseRemoteKey(remoteKey('src-2', 'db-01', 'backup-20260101-000000')), { sourceId: 'src-2', instance: 'db-01', name: 'backup-20260101-000000' });
});

test('parseRemoteKey returns null for a malformed key', () => {
  assert.equal(parseRemoteKey('not-a-valid-key'), null);
  assert.equal(parseRemoteKey(''), null);
});
