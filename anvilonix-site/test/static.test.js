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
  assert.equal((await fetch(`${base}/healthz`, { method: 'HEAD' })).status, 200);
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
  assert.equal(res.status, 404);
  const body = await res.text();
  assert.doesNotMatch(body, /createHandler/);
});

test('only GET and HEAD are allowed', async () => {
  const res = await fetch(`${base}/`, { method: 'POST' });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('allow'), 'GET, HEAD');
});

test('overview keeps its anchors, tabs, and build identity wired up', async () => {
  const html = await (await fetch(`${base}/`)).text();
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  for (const id of ['main', 'what', 'arch', 'suite', 'homelab', 'why', 'compare', 'explore', 'faq', 'build']) {
    assert.ok(ids.has(id), `missing #${id}`);
  }

  const anchors = [...html.matchAll(/href="#([^"]+)"/g)].map(m => m[1]);
  assert.ok(anchors.length >= 10, `only ${anchors.length} in-page links`);
  for (const anchor of anchors) assert.ok(ids.has(anchor), `href="#${anchor}" has no target`);

  const panels = [...html.matchAll(/id="(panel-[a-z]+)"[^>]*aria-labelledby="(tab-[a-z]+)"/g)];
  assert.equal(panels.length, 5);
  for (const [, panel, tab] of panels) {
    assert.ok(ids.has(tab), `missing ${tab}`);
    assert.match(html, new RegExp(`aria-controls="${panel}"`), `${panel} has no tab`);
  }

  assert.match(html, /href="\/site\.css"/);
  assert.match(html, /src="\/site\.js"/);
  assert.match(html, /<main id="main" tabindex="-1">/);

  const archNodes = [...html.matchAll(/<button class="node"[^>]*>/g)].map(m => m[0]);
  assert.equal(archNodes.length, 7);
  for (const button of archNodes) {
    assert.match(button, /aria-controls="arch-detail"/);
    assert.match(button, /aria-pressed="(true|false)"/);
  }
  assert.equal(archNodes.filter(b => /aria-pressed="true"/.test(b)).length, 1, 'exactly one layer starts selected');

  const goalButtons = [...html.matchAll(/<button class="goal"[^>]*>/g)].map(m => m[0]);
  assert.equal(goalButtons.length, 5);
  for (const button of goalButtons) {
    assert.match(button, /aria-controls="reco-out"/);
    assert.match(button, /aria-pressed="false"/);
  }
  assert.match(await (await fetch(`${base}/site.js`)).text(), /\/build-info\.json/);
  assert.match(html, /Anvilonix Hosts/);
  assert.match(html, /Anvilonix Gateway/);
  for (const retired of [/SSO bridge/, /classic layout at \/classic\//, /Kubernetes\/ArgoCD/, /share one identity/]) {
    assert.doesNotMatch(html, retired, `retired copy returned: ${retired}`);
  }
});

test('HEAD returns headers without a body', async () => {
  const res = await fetch(`${base}/`, { method: 'HEAD' });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '');
});

test('security headers are set on pages, assets, and errors alike', async () => {
  const page = await fetch(`${base}/`);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');

  const missing = await fetch(`${base}/does-not-exist`);
  assert.equal(missing.headers.get('x-content-type-options'), 'nosniff');
  assert.match(missing.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('the page ships its own script and stylesheet, with no inline code', async () => {
  const html = await (await fetch(`${base}/`)).text();
  assert.doesNotMatch(html, /<style[\s>]/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/, 'inline script would need unsafe-inline');
  assert.doesNotMatch(html, /\sstyle="/);

  const js = await fetch(`${base}/site.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  const css = await fetch(`${base}/site.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
});

test('static responses carry validators and honour If-None-Match', async () => {
  const first = await fetch(`${base}/`);
  const etag = first.headers.get('etag');
  assert.ok(etag, 'missing etag');
  assert.match(etag, /^W\/"/);
  assert.ok(first.headers.get('last-modified'));

  const second = await fetch(`${base}/`, { headers: { 'if-none-match': etag } });
  assert.equal(second.status, 304);
  assert.equal(await second.text(), '');

  const mismatch = await fetch(`${base}/`, { headers: { 'if-none-match': 'W/"0-0"' } });
  assert.equal(mismatch.status, 200);

  const css = await fetch(`${base}/anvilonix-palette.css`);
  assert.equal(css.headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(`${base}/anvilonix-palette.css`, { headers: { 'if-none-match': css.headers.get('etag') } })).status, 304);
});


test('public build metadata is JSON with no-store while regular assets revalidate', async t => {
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
  const publicDir=await mkdtemp(join(tmpdir(),'site-release-'));t.after(()=>rm(publicDir,{recursive:true,force:true}));
  await writeFile(join(publicDir,'build-info.json'),JSON.stringify({schemaVersion:1,app:'anvilonix-site',revision:'a'.repeat(40)}));await writeFile(join(publicDir,'style.css'),'body{}');
  const temporary=createServer(createHandler({publicDir}));await new Promise(resolve=>temporary.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>temporary.close(resolve)));
  const origin=`http://127.0.0.1:${temporary.address().port}`,metadata=await fetch(origin+'/build-info.json');assert.equal(metadata.status,200);assert.match(metadata.headers.get('content-type'),/application\/json/);assert.equal(metadata.headers.get('cache-control'),'no-store');assert.equal((await metadata.json()).app,'anvilonix-site');assert.equal((await fetch(origin+'/style.css')).headers.get('cache-control'),'no-cache');assert.equal((await fetch(origin+'/..%2fserver.js')).status,404);
});
