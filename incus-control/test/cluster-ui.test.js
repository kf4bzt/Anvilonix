import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('cluster view + target + move are wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="nav-cluster"/);
  assert.match(html, /id="cluster-view"/);
  assert.match(html, /id="move-dialog"/);
  assert.match(js, /function showCluster\(/);
  assert.match(js, /function loadCluster\(/);
  assert.match(js, /\/cluster`/);
  assert.match(js, /\/instances\/\$\{encodeURIComponent\([^)]+\)\}\/move/);
  assert.match(js, /el\.id === 'operations-center' \|\| el\.id === 'dashboard-loading' \|\| el\.id === 'fleet-view' \|\| el\.id === 'cluster-view'/);
  assert.match(js, /Incus version/);
  assert.match(js, /IP address/);
});

test('cluster member cards show the real CPU model when available, not just thread count', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf("const cards = clusterMembers.map((m) => {");
  const end = js.indexOf('}).join', start);
  const fn = js.slice(start, end);
  assert.match(fn, /m\.cpuModel/);
  assert.match(fn, /<span>CPU<\/span>/);
});

test('cluster member cards show storage % when a member reports usage, and omit the row when it does not', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf("const cards = clusterMembers.map((m) => {");
  const end = js.indexOf('}).join', start);
  const fn = js.slice(start, end);
  assert.match(fn, /m\.storageTotal/);
  assert.match(fn, /m\.storageUsed/);
  assert.match(fn, /storagePct == null \? '' :/);
  assert.match(fn, /<span>Storage<\/span>/);
});
