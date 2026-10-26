import { strict as assert } from 'node:assert';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';

import { createHandler } from '../server.js';

let server;
let base;

before(async () => {
  server = createServer(createHandler()).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server?.close());

test('healthz reports ok', async () => {
  const res = await fetch(`${base}/healthz`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, app: 'anvilonix-site' });
});

test('root serves the overview page', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /Anvilonix Incus Project/);
});

test('missing files return 404', async () => {
  const res = await fetch(`${base}/does-not-exist`);
  assert.equal(res.status, 404);
});

test('path traversal is refused', async () => {
  const res = await fetch(`${base}/..%2fserver.js`);
  assert.ok(res.status === 403 || res.status === 404, `unexpected ${res.status}`);
  const body = await res.text();
  assert.doesNotMatch(body, /createHandler/);
});

test('only GET and HEAD are allowed', async () => {
  const res = await fetch(`${base}/`, { method: 'POST' });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('allow'), 'GET, HEAD');
});

test('HEAD returns headers without a body', async () => {
  const res = await fetch(`${base}/`, { method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '');
});
