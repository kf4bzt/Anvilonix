import test from 'node:test';
import assert from 'node:assert/strict';
import { createIncusClient } from '../lib/incusClient.js';

function fakeRequest(calls, resp = { statusCode: 200, json: { type: 'sync', metadata: [] } }) {
  return async (args) => { calls.push(args); return resp; };
}

test('listBackups uses recursion and returns metadata', async () => {
  const calls = [];
  const c = createIncusClient({ request: fakeRequest(calls, { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'backup-1' }] } }) });
  const out = await c.listBackups('web');
  assert.deepEqual(out, [{ name: 'backup-1' }]);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].path, '/1.0/instances/web/backups?recursion=1');
});

test('createBackup POSTs the spec to the backups collection', async () => {
  const calls = [];
  const c = createIncusClient({ request: fakeRequest(calls, { statusCode: 200, json: { type: 'sync', metadata: {} } }) });
  await c.createBackup('web', { name: 'backup-1', optimized_storage: true });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, '/1.0/instances/web/backups');
  assert.deepEqual(calls[0].body, { name: 'backup-1', optimized_storage: true });
});

test('deleteBackup targets the named backup', async () => {
  const calls = [];
  const c = createIncusClient({ request: fakeRequest(calls, { statusCode: 200, json: { type: 'sync', metadata: {} } }) });
  await c.deleteBackup('web', 'backup-1');
  assert.equal(calls[0].method, 'DELETE');
  assert.equal(calls[0].path, '/1.0/instances/web/backups/backup-1');
});
