import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreBackup } from '../lib/restoreBackup.js';

test('when the instance exists: stops it, deletes it, then imports the backup', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({ name: 'web-01' }),
    stopInstance: async () => { calls.push('stop'); },
    deleteInstance: async () => { calls.push('delete'); },
    restoreFromBackup: async (name) => { calls.push(`restore ${name}`); },
  };
  const storageTarget = { download: async (key) => { calls.push(`download ${key}`); return 'a-stream'; } };
  await restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-20260904-000000', client, storageTarget });
  assert.deepEqual(calls, ['stop', 'delete', 'download src-1/web-01/backup-20260904-000000.tar.gz', 'restore web-01']);
});

test('when no instance exists: skips stop/delete, imports straight away', async () => {
  const calls = [];
  const client = {
    getInstance: async () => { const e = new Error('not found'); e.statusCode = 404; throw e; },
    stopInstance: async () => { calls.push('stop'); },
    deleteInstance: async () => { calls.push('delete'); },
    restoreFromBackup: async (name) => { calls.push(`restore ${name}`); },
  };
  const storageTarget = { download: async () => 'a-stream' };
  await restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget });
  assert.deepEqual(calls, ['restore web-01']);
});

test('a real getInstance failure (not a 404) propagates — never silently treated as "does not exist"', async () => {
  const client = { getInstance: async () => { throw new Error('connection reset'); } };
  await assert.rejects(() => restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'b', client, storageTarget: {} }), /connection reset/);
});

test('a stop failure is swallowed (best-effort — "already stopped" is not a real failure)', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({}),
    stopInstance: async () => { throw new Error('already stopped'); },
    deleteInstance: async () => { calls.push('delete'); },
    restoreFromBackup: async () => { calls.push('restore'); },
  };
  const storageTarget = { download: async () => 'a-stream' };
  await restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'b', client, storageTarget });
  assert.deepEqual(calls, ['delete', 'restore']);
});

test('a delete failure propagates — must never proceed to import over a still-live instance', async () => {
  const client = { getInstance: async () => ({}), stopInstance: async () => {}, deleteInstance: async () => { throw new Error('delete failed: instance busy'); } };
  await assert.rejects(() => restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'b', client, storageTarget: {} }), /delete failed/);
});

test('restoring under a new name keeps the live instance and lands on the requested node', async () => {
  const calls = [];
  const client = {
    getInstance: async (name) => { const e = new Error('not found'); e.statusCode = 404; throw e; void name; },
    stopInstance: async () => { calls.push('stop'); },
    deleteInstance: async () => { calls.push('delete'); },
    restoreFromBackup: async (name, _stream, opts) => { calls.push(`restore ${name} ${opts && opts.target}`); },
  };
  const storageTarget = { download: async () => 'a-stream' };
  await restoreBackup({ source: { id: 'src-1' }, instance: 'forgejo', backupName: 'backup-1', client, storageTarget, restoreAs: 'forgejo-restore', target: 'incus-lab02', replace: false });
  assert.deepEqual(calls, ['restore forgejo-restore incus-lab02']);
});

test('a restoreFromBackup failure propagates', async () => {
  const client = {
    getInstance: async () => { const e = new Error('not found'); e.statusCode = 404; throw e; },
    restoreFromBackup: async () => { throw new Error('import failed: corrupt tarball'); },
  };
  const storageTarget = { download: async () => 'a-stream' };
  await assert.rejects(() => restoreBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'b', client, storageTarget }), /corrupt tarball/);
});
