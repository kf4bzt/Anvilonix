import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIncidents } from '../incidents.js';
import { createHistory } from '../history.js';
import { createHandler } from '../server.js';

const T0 = Date.UTC(2026, 10, 1), MIN = 60000, DAY = 86400000;
const iso = (t) => new Date(t).toISOString();

test('incidents open on down, close on recovered, survive a restart and expire after 90 days', async () => {
  const file = join(await mkdtemp(join(tmpdir(), 'mon-inc-')), 'incidents.json');
  let now = T0;
  const a = createIncidents({ file, clock: () => now });
  await a.observe({ event: 'down', name: 'RustFS', since: iso(T0), at: iso(T0 + MIN), error: 'HTTP 502' });
  await a.observe({ event: 'down', name: 'RustFS', since: iso(T0), at: iso(T0 + 2 * MIN), error: 'again' });
  assert.deepEqual(a.recent(), [{ name: 'RustFS', start: iso(T0), end: null, error: 'HTTP 502' }]);
  now = T0 + 20 * MIN;
  await a.observe({ event: 'recovered', name: 'RustFS', since: iso(T0), at: iso(now) });
  const b = createIncidents({ file, clock: () => now });
  await b.load();
  assert.deepEqual(b.recent(), [{ name: 'RustFS', start: iso(T0), end: iso(T0 + 20 * MIN), error: 'HTTP 502' }]);
  now = T0 + 31 * DAY;
  assert.equal(b.recent(30).length, 0);
  assert.equal(b.recent(90).length, 1);
  now = T0 + 91 * DAY;
  await b.observe({ event: 'down', name: 'Other', since: iso(now), at: iso(now), error: 'x' });
  assert.deepEqual(b.recent(365).map((i) => i.name), ['Other']);
});

test('uptime is the share of passing checks; summaries count samples, not buckets', () => {
  let now = T0;
  const h = createHistory({ clock: () => now });
  // 9 passing checks then 1 failing in one minute, then 10 passing in the next.
  for (let i = 0; i < 9; i++) h.record({ 'service:RustFS:up': 1, 'service:RustFS:latency': 40 }, T0 + i * 5000);
  h.record({ 'service:RustFS:up': 0 }, T0 + 50000);
  for (let i = 0; i < 10; i++) h.record({ 'service:RustFS:up': 1, 'service:RustFS:latency': 60 }, T0 + MIN + i * 5000);
  now = T0 + 2 * MIN;
  assert.deepEqual(h.summary('service:RustFS:up', '24h'), { mean: 0.95, samples: 20 });
  assert.equal(h.summary('service:RustFS:latency', '24h').mean, (9 * 40 + 10 * 60) / 19);
  assert.equal(h.query('service:RustFS:up', '1h').unit, 'ratio');
  assert.equal(h.query('service:RustFS:latency', '1h').unit, 'ms');
  assert.equal(h.summary('service:none:up', '24h'), null);
  assert.equal(h.summary('service:RustFS:up', 'bogus'), null);
});

test('GET /api/services/status needs sign-in', async (t) => {
  const body = { generatedAt: 'x', services: [], incidents: [] };
  const server = http.createServer(createHandler({ getState: () => ({}), getServiceStatus: () => body, username: 'viewer', password: 'very-secret-password' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/api/services/status`)).status, 401);
  assert.deepEqual(await (await fetch(`${base}/api/services/status`, { headers: { authorization: `Basic ${Buffer.from('viewer:very-secret-password').toString('base64')}` } })).json(), body);
});
