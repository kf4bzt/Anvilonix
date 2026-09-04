import test from 'node:test';
import assert from 'node:assert/strict';
import { makeIncusClient } from '../lib/incusClient.js';

test('createBackup posts the spec and waits on the operation', async () => {
  const calls = [];
  const fakeCall = async (method, path, body) => {
    calls.push({ method, path, body });
    return { status: 'Success' };
  };
  const client = makeIncusClient({ call: fakeCall });
  await client.createBackup('web-01', { name: 'backup-1', optimized_storage: true });
  assert.deepEqual(calls[0], { method: 'POST', path: '/1.0/instances/web-01/backups', body: { name: 'backup-1', optimized_storage: true } });
});

test('listBackups/getBackup/deleteBackup hit the right paths', async () => {
  const calls = [];
  const client = makeIncusClient({ call: async (method, path) => { calls.push(`${method} ${path}`); return []; } });
  await client.listBackups('web-01');
  await client.getBackup('web-01', 'backup-1');
  await client.deleteBackup('web-01', 'backup-1');
  assert.deepEqual(calls, [
    'GET /1.0/instances/web-01/backups?recursion=1',
    'GET /1.0/instances/web-01/backups/backup-1',
    'DELETE /1.0/instances/web-01/backups/backup-1',
  ]);
});

test('testConnection/listInstances hit the right paths', async () => {
  const calls = [];
  const client = makeIncusClient({ call: async (method, path) => { calls.push(`${method} ${path}`); return []; } });
  await client.testConnection();
  await client.listInstances();
  assert.deepEqual(calls, ['GET /1.0', 'GET /1.0/instances?recursion=1']);
});

test('instance names are URL-encoded in every path', async () => {
  const calls = [];
  const client = makeIncusClient({ call: async (method, path) => { calls.push(path); return []; } });
  await client.createBackup('web/01', { name: 'a b' });
  await client.getBackup('web/01', 'a b');
  assert.deepEqual(calls, [
    '/1.0/instances/web%2F01/backups',
    '/1.0/instances/web%2F01/backups/a%20b',
  ]);
});
