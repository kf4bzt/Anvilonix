import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteInstanceWithStop } from '../lib/deleteInstance.js';

test('deleteInstanceWithStop stops a running instance first, then deletes', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({ name: 'web', status: 'Running' }),
    instanceAction: async (n, a, o) => { calls.push(['action', n, a, o.force]); return { status: 'Success' }; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  };
  await deleteInstanceWithStop(client, 'web');
  assert.deepEqual(calls, [['action', 'web', 'stop', true], ['delete', 'web']]);
});

test('deleteInstanceWithStop does not stop an already-stopped instance', async () => {
  const calls = [];
  const client = {
    getInstance: async () => ({ name: 'web', status: 'Stopped' }),
    instanceAction: async () => { calls.push('action'); return {}; },
    deleteInstance: async (n) => { calls.push(['delete', n]); return { status: 'Success' }; },
  };
  await deleteInstanceWithStop(client, 'web');
  assert.deepEqual(calls, [['delete', 'web']]);
});

test('deleteInstanceWithStop tolerates a stale Running status: stop reports already-stopped, delete still runs', async () => {
  let deleted = false;
  const client = {
    getInstance: async () => ({ name: 'k', status: 'Running' }),
    instanceAction: async () => { const e = new Error('The instance is already stopped'); e.statusCode = 502; e.expose = true; throw e; },
    deleteInstance: async () => { deleted = true; return { status: 'Success' }; },
  };
  await deleteInstanceWithStop(client, 'k');
  assert.equal(deleted, true);
});

test('deleteInstanceWithStop re-throws a stop failure that is NOT already-stopped, and never attempts delete', async () => {
  let deleted = false;
  const client = {
    getInstance: async () => ({ name: 'k', status: 'Running' }),
    instanceAction: async () => { const e = new Error('permission denied'); e.statusCode = 502; e.expose = true; throw e; },
    deleteInstance: async () => { deleted = true; return { status: 'Success' }; },
  };
  await assert.rejects(() => deleteInstanceWithStop(client, 'k'), /permission denied/);
  assert.equal(deleted, false);
});
