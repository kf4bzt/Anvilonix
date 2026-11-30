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

test('overview matches the current suite', async () => {
  const res = await fetch(`${base}/`);
  const html = await res.text();
  assert.match(html, /href="https:\/\/gitlab\.timsseclab\.com\/kf4bzt\/homelab"/);
  assert.match(html, /incus-control\/MANIFESTO\.md/);
  assert.match(html, /Anvilonix Hosts/);
  assert.match(html, /Anvilonix Gateway/);
  assert.doesNotMatch(html, /start with Incus Control alone/);
  assert.doesNotMatch(html, /The web panel that manages/);
  assert.doesNotMatch(html, /classic layout at \/classic\//);
  assert.doesNotMatch(html, /share one identity/);
  assert.doesNotMatch(html, /SSO bridge/);
  assert.doesNotMatch(html, /Start with Incus Control'/);
  assert.match(html, /single user directory is not built yet/);
  assert.match(html, /Start with Control and the Dashboard/);
  assert.doesNotMatch(html, /Kubernetes\/ArgoCD/);
  assert.doesNotMatch(html, /Deep instance workspace/);
  assert.match(html, /Install with Docker Compose/);
});

test('HEAD returns headers without a body', async () => {
  const res = await fetch(`${base}/`, { method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '');
});


test('public build metadata is JSON with no-store while regular assets remain cacheable', async t => {
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
  const publicDir=await mkdtemp(join(tmpdir(),'site-release-'));t.after(()=>rm(publicDir,{recursive:true,force:true}));
  await writeFile(join(publicDir,'build-info.json'),JSON.stringify({schemaVersion:1,app:'anvilonix-site',revision:'a'.repeat(40)}));await writeFile(join(publicDir,'style.css'),'body{}');
  const temporary=createServer(createHandler({publicDir}));await new Promise(resolve=>temporary.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>temporary.close(resolve)));
  const origin=`http://127.0.0.1:${temporary.address().port}`,metadata=await fetch(origin+'/build-info.json');assert.equal(metadata.status,200);assert.match(metadata.headers.get('content-type'),/application\/json/);assert.equal(metadata.headers.get('cache-control'),'no-store');assert.equal((await metadata.json()).app,'anvilonix-site');assert.equal((await fetch(origin+'/style.css')).headers.get('cache-control'),'public, max-age=3600');assert.equal((await fetch(origin+'/..%2fserver.js')).status,404);
});
