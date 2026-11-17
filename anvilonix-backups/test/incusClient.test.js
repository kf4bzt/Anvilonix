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

test('createSnapshot/listSnapshots/deleteSnapshot/restoreSnapshot hit the right paths', async () => {
  const calls = [];
  const client = makeIncusClient({ call: async (method, path, body) => { calls.push({ method, path, body }); return {}; } });
  await client.createSnapshot('web-01', { name: 'snap-1', stateful: false });
  await client.listSnapshots('web-01');
  await client.deleteSnapshot('web-01', 'snap-1');
  await client.restoreSnapshot('web-01', 'snap-1');
  assert.deepEqual(calls[0], { method: 'POST', path: '/1.0/instances/web-01/snapshots', body: { name: 'snap-1', stateful: false } });
  assert.equal(calls[1].path, '/1.0/instances/web-01/snapshots?recursion=1');
  assert.equal(calls[2].path, '/1.0/instances/web-01/snapshots/snap-1');
  assert.equal(calls[2].method, 'DELETE');
  // Restoring in place is a PUT to the instance itself, not delete+recreate.
  assert.deepEqual(calls[3], { method: 'PUT', path: '/1.0/instances/web-01', body: { restore: 'snap-1' } });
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

test('getInstance/stopInstance/deleteInstance/restoreFromBackup hit the right paths', async () => {
  const calls = [];
  const client = makeIncusClient({ call: async (method, path, body, deadlines, extra) => { calls.push({ method, path, body, extra }); return {}; } });
  await client.getInstance('web-01');
  await client.stopInstance('web-01');
  await client.deleteInstance('web-01');
  await client.restoreFromBackup('web-01', 'fake-stream');
  assert.equal(calls[0].path, '/1.0/instances/web-01');
  assert.equal(calls[1].path, '/1.0/instances/web-01/state');
  assert.deepEqual(calls[1].body, { action: 'stop', timeout: 30, force: true });
  assert.equal(calls[2].method, 'DELETE');
  assert.equal(calls[2].path, '/1.0/instances/web-01');
  assert.equal(calls[3].method, 'POST');
  assert.equal(calls[3].path, '/1.0/instances');
  assert.equal(calls[3].extra.stream, 'fake-stream');
  assert.equal(calls[3].extra.contentType, 'application/octet-stream');
  assert.deepEqual(calls[3].extra.headers, { 'X-Incus-name': 'web-01' });
});

test('listInstances hides restore-drill copies and restore labels a drill import', async () => {
  const seen = [];
  const client = makeIncusClient({ call: async (method, path, _body, _deadlines, options) => {
    seen.push(options?.headers?.['X-Incus-config']);
    return method === 'GET' ? [{ name: 'web', config: {} }, { name: 'drill-web-a1b2c3', config: { 'user.anvilonix.drill': 'drill-0123456789abcdef' } }] : {};
  } });
  assert.deepEqual((await client.listInstances()).map((i) => i.name), ['web']);
  await client.restoreFromBackup('drill-web-a1b2c3', null, { recoveryId: 'job-1', drillId: 'drill-0123456789abcdef' });
  assert.match(seen.at(-1), / user\.anvilonix\.recovery=job-1 user\.anvilonix\.drill=drill-0123456789abcdef$/);
  await client.restoreFromBackup('recovered', null, { recoveryId: 'job-2' });
  assert.doesNotMatch(seen.at(-1), /anvilonix\.drill/);
});
