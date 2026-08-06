import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCephClient } from '../lib/cephClient.js';

// A scripted transport: maps `${method} ${path}` to a canned { statusCode, json },
// mirroring test/incusClient.test.js's fakeTransport pattern.
function fakeTransport(routes) {
  const calls = [];
  const request = async ({ method, path }) => {
    calls.push({ method, path });
    const key = `${method} ${path}`;
    if (!(key in routes)) throw new Error(`unexpected call ${key}`);
    return routes[key];
  };
  return { request, calls };
}

test('getHealth calls GET /health and returns the parsed body', async () => {
  const { request, calls } = fakeTransport({
    'GET /health': { statusCode: 200, json: { status: 'HEALTH_OK', checks: {} } },
  });
  const client = createCephClient({ request });
  assert.deepEqual(await client.getHealth(), { status: 'HEALTH_OK', checks: {} });
  assert.deepEqual(calls[0], { method: 'GET', path: '/health' });
});

test('getOsdStatus calls GET /osd and returns the parsed body', async () => {
  const { request } = fakeTransport({
    'GET /osd': { statusCode: 200, json: [{ id: 0, up: true, in: true }] },
  });
  const client = createCephClient({ request });
  assert.deepEqual(await client.getOsdStatus(), [{ id: 0, up: true, in: true }]);
});

test('getPools calls GET /pool and returns the parsed body', async () => {
  const { request } = fakeTransport({
    'GET /pool': { statusCode: 200, json: [{ pool_name: 'rbd', pg_num: 32 }] },
  });
  const client = createCephClient({ request });
  assert.deepEqual(await client.getPools(), [{ pool_name: 'rbd', pg_num: 32 }]);
});

test('a 4xx/5xx response rejects with statusCode set', async () => {
  const { request } = fakeTransport({
    'GET /health': { statusCode: 401, json: { detail: 'Unauthorized' } },
  });
  const client = createCephClient({ request });
  await assert.rejects(() => client.getHealth(), (e) => e.statusCode === 401 && /Unauthorized/.test(e.message));
});

test('a 4xx/5xx response with no JSON detail still rejects with a usable message', async () => {
  const { request } = fakeTransport({
    'GET /osd': { statusCode: 502, json: {} },
  });
  const client = createCephClient({ request });
  await assert.rejects(() => client.getOsdStatus(), (e) => e.statusCode === 502 && /ceph error 502/.test(e.message));
});
