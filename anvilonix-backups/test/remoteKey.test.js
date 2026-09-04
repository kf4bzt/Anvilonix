import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteDir, remoteKey } from '../lib/remoteKey.js';

test('remoteDir/remoteKey match the established sourceId/instance/backup.tar.gz shape', () => {
  assert.equal(remoteDir('src-1', 'web-01'), 'src-1/web-01/');
  assert.equal(remoteKey('src-1', 'web-01', 'backup-1'), 'src-1/web-01/backup-1.tar.gz');
});
