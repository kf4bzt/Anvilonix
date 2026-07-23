import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIncusClient } from '../lib/incusClient.js';

// A scripted transport: maps `${method} ${path}` to a canned { statusCode, json }.
function fakeTransport(routes) {
  const calls = [];
  const request = async ({ method, path, body }) => {
    calls.push({ method, path, body });
    const key = `${method} ${path}`;
    if (!(key in routes)) throw new Error(`unexpected call ${key}`);
    return routes[key];
  };
  return { request, calls };
}

test('sync response returns metadata', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'web' }] } },
  });
  const client = createIncusClient({ request });
  assert.deepEqual(await client.listInstances(), [{ name: 'web' }]);
});

test('async action awaits the operation', async () => {
  const { request, calls } = fakeTransport({
    'PUT /1.0/instances/web/state': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op1' } },
    'GET /1.0/operations/op1/wait': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 200, status: 'Success' } } },
  });
  const client = createIncusClient({ request });
  const op = await client.instanceAction('web', 'start');
  assert.equal(op.status, 'Success');
  assert.deepEqual(calls[0].body, { action: 'start', timeout: 30, force: false });
});

test('error envelope rejects with statusCode', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances/ghost': { statusCode: 404, json: { type: 'error', error: 'not found', error_code: 404 } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.getInstance('ghost'), (e) => e.statusCode === 404);
});

test('failed operation rejects', async () => {
  const { request } = fakeTransport({
    'DELETE /1.0/instances/web': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op2' } },
    'GET /1.0/operations/op2/wait': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 400, err: 'instance is running' } } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.deleteInstance('web'), /instance is running/);
});

test('listImages requests local images with recursion', async () => {
  const { request } = fakeTransport({
    'GET /1.0/images?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ fingerprint: 'abc', type: 'container' }] } },
  });
  const client = createIncusClient({ request });
  const imgs = await client.listImages();
  assert.equal(imgs[0].fingerprint, 'abc');
});
