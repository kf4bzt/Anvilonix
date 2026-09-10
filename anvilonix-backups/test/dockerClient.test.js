import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDockerClient } from '../lib/dockerClient.js';

test('listContainers/inspectContainer/stop/remove/start hit the right paths', async () => {
  const calls = [];
  const client = makeDockerClient({ call: async (method, path, body, extra) => { calls.push({ method, path, body, extra }); return {}; } });
  await client.listContainers();
  await client.inspectContainer('web-01');
  await client.stopContainer('web-01');
  await client.removeContainer('web-01');
  await client.startContainer('web-01');
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
    'GET /containers/json',
    'GET /containers/web-01/json',
    'POST /containers/web-01/stop',
    'DELETE /containers/web-01',
    'POST /containers/web-01/start',
  ]);
  assert.deepEqual(calls[0].extra.query, { all: 'true' });
});

test('createContainer/createVolume post the right bodies', async () => {
  const calls = [];
  const client = makeDockerClient({ call: async (method, path, body, extra) => { calls.push({ method, path, body, extra }); return { Id: 'new-id' }; } });
  await client.createContainer('web-01', { Image: 'nginx' });
  await client.createVolume('web-01-data');
  assert.equal(calls[0].path, '/containers/create');
  assert.deepEqual(calls[0].extra.query, { name: 'web-01' });
  assert.deepEqual(calls[0].body, { Image: 'nginx' });
  assert.equal(calls[1].path, '/volumes/create');
  assert.deepEqual(calls[1].body, { Name: 'web-01-data' });
});

test('stopContainer/startContainer treat "already stopped/started" (304) as success', async () => {
  const call = async () => { const e = new Error('container already stopped'); e.statusCode = 304; throw e; };
  const client = makeDockerClient({ call });
  await client.stopContainer('web-01'); // must not throw
  await client.startContainer('web-01'); // must not throw
});

test('stopContainer propagates a real (non-304) failure', async () => {
  const call = async () => { const e = new Error('connection reset'); e.statusCode = 502; throw e; };
  const client = makeDockerClient({ call });
  await assert.rejects(() => client.stopContainer('web-01'), /connection reset/);
});

test('putArchive/loadImage send a stream through call() with the right content-type and query', async () => {
  const calls = [];
  const client = makeDockerClient({ call: async (method, path, body, extra) => { calls.push({ method, path, extra }); return {}; } });
  const fakeStream = { fake: 'stream' };
  await client.putArchive('web-01', '/data', fakeStream);
  await client.loadImage(fakeStream);
  assert.equal(calls[0].path, '/containers/web-01/archive');
  assert.equal(calls[0].extra.stream, fakeStream);
  assert.equal(calls[0].extra.contentType, 'application/x-tar');
  assert.deepEqual(calls[0].extra.query, { path: '/data' });
  assert.equal(calls[1].path, '/images/load');
  assert.equal(calls[1].extra.stream, fakeStream);
});

test('commitContainer/listImages/removeImage hit the right paths', async () => {
  const calls = [];
  const client = makeDockerClient({ call: async (method, path, body, extra) => { calls.push({ method, path, body, extra }); return { Id: 'sha256:abc' }; } });
  await client.commitContainer('web-01', 'anvilonix-snap-web-01', 'snap-1');
  await client.listImages();
  await client.removeImage('sha256:abc');
  assert.equal(calls[0].path, '/commit');
  assert.deepEqual(calls[0].extra.query, { container: 'web-01', repo: 'anvilonix-snap-web-01', tag: 'snap-1' });
  assert.equal(calls[1].path, '/images/json');
  assert.equal(calls[2].method, 'DELETE');
  assert.equal(calls[2].path, `/images/${encodeURIComponent('sha256:abc')}`);
});

test('getArchive/exportImage use request() directly with responseStream, bypassing call()', async () => {
  const seen = [];
  const fakeStream = { fake: 'stream' };
  const request = async (req) => { seen.push(req); return { statusCode: 200, stream: fakeStream }; };
  const client = makeDockerClient({ call: async () => { throw new Error('must not use call() for streaming reads'); }, request });
  assert.equal(await client.getArchive('web-01', '/data'), fakeStream);
  assert.equal(await client.exportImage('nginx'), fakeStream);
  assert.equal(seen[0].path, '/containers/web-01/archive');
  assert.deepEqual(seen[0].query, { path: '/data' });
  assert.equal(seen[0].responseStream, true);
  assert.equal(seen[1].path, '/images/nginx/get');
});
