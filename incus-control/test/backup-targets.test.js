import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteDir, remoteKey, makeUploader } from '../lib/backupTargets/index.js';

test('remoteDir/remoteKey build clean, prefixed paths', () => {
  assert.equal(remoteDir('backups/', 'web'), 'backups/web');
  assert.equal(remoteDir('', 'web'), 'web');
  assert.equal(remoteKey('backups', 'web', 'backup-1'), 'backups/web/backup-1.tar.gz');
  assert.equal(remoteKey('/p/', '/web/', 'b'), 'p/web/b.tar.gz');
});

test('makeUploader dispatches by type and exposes the interface', () => {
  const s3 = makeUploader({ type: 's3', config: { endpoint: 'h', bucket: 'b' } }, { accessKey: 'a', secretKey: 's' });
  for (const m of ['upload', 'list', 'remove', 'test']) assert.equal(typeof s3[m], 'function');
  const sftp = makeUploader({ type: 'sftp', config: { host: 'h', path: '/b' } }, { password: 'p' });
  for (const m of ['upload', 'list', 'remove', 'test']) assert.equal(typeof sftp[m], 'function');
});

test('makeUploader rejects an unknown type', () => {
  assert.throws(() => makeUploader({ type: 'ftp', config: {} }, {}));
});
