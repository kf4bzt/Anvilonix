import test from 'node:test';
import assert from 'node:assert/strict';
import { createDockerCall } from '../lib/dockerTransport.js';

test('createDockerCall returns parsed JSON on 2xx', async () => {
  const request = async () => ({ statusCode: 200, json: { Id: 'abc' } });
  const call = createDockerCall({ request });
  assert.deepEqual(await call('GET', '/containers/abc/json'), { Id: 'abc' });
});

test('createDockerCall throws Docker\'s own {message} on a non-2xx response', async () => {
  const request = async () => ({ statusCode: 404, json: { message: 'No such container: abc' } });
  const call = createDockerCall({ request });
  await assert.rejects(() => call('GET', '/containers/abc/json'), /No such container/);
});

test('createDockerCall throws a generic message when the error body has none', async () => {
  const request = async () => ({ statusCode: 500, json: {} });
  const call = createDockerCall({ request });
  await assert.rejects(() => call('GET', '/x'), /docker error 500/);
});

test('createDockerCall passes a stream + extra headers/query through to request() unchanged', async () => {
  const seen = [];
  const request = async (req) => { seen.push(req); return { statusCode: 200, json: {} }; };
  const call = createDockerCall({ request });
  const fakeStream = { fake: 'stream' };
  await call('PUT', '/containers/abc/archive', undefined, { stream: fakeStream, contentType: 'application/x-tar', query: { path: '/data' } });
  assert.equal(seen[0].stream, fakeStream);
  assert.equal(seen[0].contentType, 'application/x-tar');
  assert.deepEqual(seen[0].query, { path: '/data' });
});
