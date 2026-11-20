import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, writeFile, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHistory, seriesValues, unitOf } from '../history.js';
import { createHandler } from '../server.js';

const T0 = Date.UTC(2026, 10, 20, 12, 0, 0);
const MIN = 60000, HOUR = 3600000, DAY = 86400000;

test('a snapshot contributes node, running-workload and pool series; unknowns are left out', () => {
  const v = seriesValues({
    nodes: [{ id: 'n1', cpuPercent: 40, memoryUsed: 2, memoryTotal: 8 }, { id: 'n2', cpuPercent: null, memoryUsed: null, memoryTotal: 8 }],
    workloads: [{ id: '["s","default","web"]', status: 'Running', cpuCoresUsed: 0.5, memoryUsed: 512 * 1048576 }, { id: 'off', status: 'Stopped', cpuCoresUsed: 0, memoryUsed: 1 }],
    storage: [{ id: 'p', used: 30, total: 120 }, { id: 'q', used: 1, total: 0 }],
  });
  assert.deepEqual(v, { 'node:n1:cpu': 40, 'node:n1:memory': 25, 'workload:["s","default","web"]:cpu': 0.5, 'workload:["s","default","web"]:memory': 512, 'pool:p:used': 25 });
  assert.equal(unitOf('workload:x:memory'), 'MiB');
  assert.equal(unitOf('node:x:cpu'), 'percent');
  assert.equal(unitOf('bogus'), null);
});

test('1-minute buckets keep average and peak; ranges pick the tier; old buckets expire', () => {
  let now = T0;
  const h = createHistory({ clock: () => now });
  h.record({ 'node:n:cpu': 10 }, T0);
  h.record({ 'node:n:cpu': 30 }, T0 + 15000);
  h.record({ 'node:n:cpu': 50 }, T0 + MIN);
  now = T0 + MIN + 1000;
  assert.deepEqual(h.query('node:n:cpu', '1h'), { unit: 'percent', step: MIN, points: [[T0, 20, 30], [T0 + MIN, 50, 50]] });
  // 15-minute bucket averages every sample in it.
  assert.deepEqual(h.query('node:n:cpu', '7d').points, [[T0, 30, 50]]);
  assert.equal(h.query('node:n:cpu', '30d').step, 15 * MIN);
  assert.deepEqual(h.query('missing:x:cpu', '24h').points, []);
  assert.throws(() => h.query('node:n:cpu', '2y'), /range must be/);
  // After 2 hours the 1h range is empty but 24h still has the points.
  now = T0 + 2 * HOUR;
  assert.deepEqual(h.query('node:n:cpu', '1h').points, []);
  assert.equal(h.query('node:n:cpu', '24h').points.length, 2);
  // A new sample after 25 hours drops the fine buckets, keeps the coarse one.
  now = T0 + 25 * HOUR;
  h.record({ 'node:n:cpu': 70 }, now);
  assert.deepEqual(h.query('node:n:cpu', '24h').points.map((p) => p[1]), [70]);
  assert.equal(h.query('node:n:cpu', '30d').points.length, 2);
  // After 31 days the series is gone entirely.
  now = T0 + 56 * DAY;
  h.record({ 'node:other:cpu': 1 }, now);
  assert.equal(h.has('node:n:cpu'), false);
});

test('invalid keys and values are ignored; the series count is capped', () => {
  const h = createHistory({ clock: () => T0, maxSeries: 2 });
  h.record({ 'nope': 1, 'node:a:cpu': -1, 'node:b:cpu': NaN, 'node:c:bogus': 3 }, T0);
  assert.equal(h.size(), 0);
  h.record({ 'node:a:cpu': 1, 'node:b:cpu': 2, 'node:c:cpu': 3 }, T0);
  assert.equal(h.size(), 2);
});

test('history survives a restart through its file; a corrupt file starts empty', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mon-history-'));
  const file = join(dir, 'data', 'history.json');
  let now = T0;
  const a = createHistory({ file, clock: () => now });
  a.record({ 'workload:w:memory': 100 }, T0);
  a.record({ 'workload:w:memory': 300 }, T0 + 1000);
  await a.save();
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.schemaVersion, 1);
  now = T0 + 5 * MIN;
  const b = createHistory({ file, clock: () => now });
  await b.load();
  assert.deepEqual(b.query('workload:w:memory', '1h').points, [[T0, 200, 300]]);
  await writeFile(file, '{not json');
  const logs = [];
  const c = createHistory({ file, clock: () => now, log: (m) => logs.push(m) });
  await c.load();
  assert.equal(c.size(), 0);
  assert.match(logs[0], /history-unreadable/);
});

test('an unwritable history folder is logged once and retried', async (t) => {
  if (process.getuid?.() === 0) return t.skip('root can write anywhere');
  const dir = await mkdtemp(join(tmpdir(), 'mon-history-'));
  await mkdir(join(dir, 'locked'));
  await chmod(join(dir, 'locked'), 0o500);
  const logs = [];
  const h = createHistory({ file: join(dir, 'locked', 'history.json'), clock: () => T0, log: (m) => logs.push(m) });
  h.record({ 'node:n:cpu': 1 }, T0); await h.save();
  h.record({ 'node:n:cpu': 2 }, T0); await h.save();
  assert.equal(logs.length, 1);
  assert.match(logs[0], /history-save-failed/);
});

test('GET /api/history needs sign-in, validates the request and returns each series', async (t) => {
  const history = createHistory({ clock: () => T0 + 1000 });
  history.record({ 'node:n:cpu': 42 }, T0);
  const server = http.createServer(createHandler({ getState: () => ({}), history, username: 'viewer', password: 'very-secret-password' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`, auth = { authorization: `Basic ${Buffer.from('viewer:very-secret-password').toString('base64')}` };
  assert.equal((await fetch(`${base}/api/history?series=node:n:cpu`)).status, 401);
  assert.equal((await fetch(`${base}/api/history`, { headers: auth })).status, 400);
  assert.equal((await fetch(`${base}/api/history?series=node:n:cpu&range=1y`, { headers: auth })).status, 400);
  assert.equal((await fetch(`${base}/api/history?${Array.from({ length: 9 }, (_, i) => `series=node:${i}:cpu`).join('&')}`, { headers: auth })).status, 400);
  const res = await fetch(`${base}/api/history?series=${encodeURIComponent('node:n:cpu')}&series=node:n:memory&range=1h`, { headers: auth });
  const body = await res.json();
  assert.equal(body.range, '1h');
  assert.deepEqual(body.series['node:n:cpu'].points, [[T0, 42, 42]]);
  assert.deepEqual(body.series['node:n:memory'], { unit: 'percent', step: MIN, points: [] });
});
