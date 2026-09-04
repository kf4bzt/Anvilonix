import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { performBackup, copyToRemote } from '../lib/performBackup.js';

test('creates on the source, uploads to storage, deletes the on-source copy, returns the name and byte size', async () => {
  const calls = [];
  const client = {
    createBackup: async (name, spec) => { calls.push(`create ${name} ${spec.name}`); },
    deleteBackup: async (name, backupName) => { calls.push(`delete ${name} ${backupName}`); },
  };
  const uploaded = [];
  const storageTarget = {
    upload: async (stream, key) => { uploaded.push(key); for await (const _ of stream); },
    stat: async () => ({ size: 12345, mtime: '2026-09-04T00:00:00.000Z' }),
  };
  const result = await performBackup({
    source: { id: 'src-1' }, instance: 'web-01', client, storageTarget,
    openBackupStream: async () => Readable.from(['bytes']),
  });
  assert.match(result.name, /^backup-\d{8}-\d{6}$/);
  assert.equal(result.bytes, 12345);
  assert.deepEqual(uploaded, [`src-1/web-01/${result.name}.tar.gz`]);
  assert.deepEqual(calls, [`create web-01 ${result.name}`, `delete web-01 ${result.name}`]);
});

test('a failed on-source delete does not fail the overall backup (best-effort cleanup)', async () => {
  const client = { createBackup: async () => {}, deleteBackup: async () => { throw new Error('already gone'); } };
  const storageTarget = { upload: async (stream) => { for await (const _ of stream); }, stat: async () => ({ size: 1, mtime: '2026-09-04T00:00:00.000Z' }) };
  const result = await performBackup({ source: { id: 'src-1' }, instance: 'web-01', client, storageTarget, openBackupStream: async () => Readable.from(['bytes']) });
  assert.ok(result.name);
});

test('openBackupStream receives the source, instance, and the exact spec name that was created', async () => {
  const seen = [];
  const client = { createBackup: async () => {}, deleteBackup: async () => {} };
  const storageTarget = { upload: async (stream) => { for await (const _ of stream); }, stat: async () => ({ size: 1, mtime: '2026-09-04T00:00:00.000Z' }) };
  await performBackup({
    source: { id: 'src-1', apiUrl: 'https://x' }, instance: 'web-01', client, storageTarget,
    openBackupStream: async (args) => { seen.push(args); return Readable.from(['bytes']); },
  });
  assert.equal(seen[0].source.apiUrl, 'https://x');
  assert.equal(seen[0].instance, 'web-01');
  assert.match(seen[0].backup, /^backup-\d{8}-\d{6}$/);
});

test('copyToRemote downloads from local storage and uploads to the remote target under the same key', async () => {
  const storageTarget = { download: async (key) => { downloadedKey = key; return Readable.from(['local bytes']); } };
  let downloadedKey;
  const uploaded = [];
  const remoteUploader = { upload: async (stream, key) => { uploaded.push(key); for await (const _ of stream); } };
  await copyToRemote({ sourceId: 'src-1', instance: 'web-01', backupName: 'backup-20260904-000000', storageTarget, remoteUploader });
  assert.equal(downloadedKey, 'src-1/web-01/backup-20260904-000000.tar.gz');
  assert.deepEqual(uploaded, ['src-1/web-01/backup-20260904-000000.tar.gz']);
});
