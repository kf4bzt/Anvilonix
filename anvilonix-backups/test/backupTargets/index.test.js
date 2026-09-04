import test from 'node:test';
import assert from 'node:assert/strict';
import { makeUploader } from '../../lib/backupTargets/index.js';

test('makeUploader dispatches on target.type', () => {
  assert.equal(typeof makeUploader({ type: 's3', config: { bucket: 'x', endpoint: 's3.example.com' } }, { accessKey: 'a', secretKey: 'b' }).upload, 'function');
  assert.equal(typeof makeUploader({ type: 'sftp', config: { host: 'x' } }, {}).upload, 'function');
});

test('makeUploader rejects an unknown type', () => {
  assert.throws(() => makeUploader({ type: 'ftp' }, {}), /unknown target type/);
});
