import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHistory } from '../history.js';
import { trend, daysToFull, capacityForecasts, rightsizing, memorySize, createSustainedTracker, createForecastAlerts, DEFAULT_RULES } from '../insights.js';
import { createHandler } from '../server.js';

const T0 = Date.UTC(2026, 9, 1), HOUR = 3600000, DAY = 86400000, MiB = 1048576;
const snapshot = {
  nodes: [{ id: 'node-a', name: 'member-a', serverId: 'lab', serverName: 'Lab' }],
  storage: [{ id: 'pool-a', name: 'default', node: 'member-a', serverName: 'Lab' }, { id: 'pool-b', name: 'flat', node: 'member-a', serverName: 'Lab' }],
  workloads: [
    { id: 'w-big', name: 'big', nodeId: 'node-a', status: 'Running', memoryAllocated: 8192 * MiB, cpuAllocated: 4, diskAllocated: 10 * 1024 * MiB },
    { id: 'w-tight', name: 'tight', nodeId: 'node-a', status: 'Running', memoryAllocated: 1024 * MiB, cpuAllocated: 2 },
    { id: 'w-new', name: 'new', nodeId: 'node-a', status: 'Running', memoryAllocated: 8192 * MiB, cpuAllocated: 4 },
  ],
};

// 10 days of samples every 15 minutes, ending "now".
function filled(now) {
  const h = createHistory({ clock: () => now });
  for (let t = now - 10 * DAY; t <= now; t += 15 * 60000) {
    const days = (t - (now - 10 * DAY)) / DAY;
    h.record({
      'pool:pool-a:used': 50 + 3 * days, // +3 points a day: 80% now, full in about 6.7 days
      'pool:pool-b:used': 40,
      'workload:w-big:memory': 900 + (t % 7) * 10, // peak ~960 MiB of 8 GiB
      'workload:w-big:cpu': 0.3, // of 4 CPUs
      'workload:w-big:disk': 20 + 0.1 * days,
      'workload:w-tight:memory': days > 9 ? 1000 : 600, // at the 1 GiB limit for the last day
      'workload:w-tight:cpu': days > 9 ? 1.95 : 0.5,
    }, t);
  }
  // Only two days of history for "new": no suggestions yet.
  for (let t = now - 2 * DAY; t <= now; t += 15 * 60000) h.record({ 'workload:w-new:memory': 100, 'workload:w-new:cpu': 0.1 }, t);
  return h;
}

test('trend fits a line, needs a day of data, and days-to-full ignores flat or shrinking use', () => {
  const pts = Array.from({ length: 10 }, (_, i) => [T0 + i * 6 * HOUR, 10 + i * 0.5]);
  const t = trend(pts);
  assert.ok(Math.abs(t.perDay - 2) < 1e-9);
  assert.equal(trend(pts.slice(0, 4)), null);
  assert.equal(trend(pts.map(([x, v], i) => [T0 + i * HOUR, v])), null);
  assert.equal(daysToFull(80, 4), 5);
  assert.equal(daysToFull(80, 0.01), null);
  assert.equal(daysToFull(80, -1), null);
});

test('forecasts: pools and sized disks, soonest first; flat use has no date', () => {
  const now = T0 + 30 * DAY, f = capacityForecasts(filled(now), snapshot);
  assert.deepEqual(f.map((x) => [x.kind, x.name]), [['pool', 'default'], ['disk', 'big'], ['pool', 'flat']]);
  assert.equal(f[0].current, 80);
  assert.ok(Math.abs(f[0].perDay - 3) < 0.05);
  assert.ok(Math.abs(f[0].daysToFull - 6.7) < 0.2);
  assert.equal(f[0].serverName, 'Lab');
  assert.equal(f[2].daysToFull, null);
  assert.equal(f[1].serverId, 'lab');
});

test('right-sizing: lower an oversized limit, raise one that is hit, wait for 7 days of data', () => {
  const now = T0 + 30 * DAY, r = rightsizing(filled(now), snapshot);
  const by = (name, resource) => r.find((x) => x.name === name && x.resource === resource);
  assert.deepEqual([by('big', 'memory').direction, by('big', 'memory').current, by('big', 'memory').suggested], ['down', '8GiB', '1536MiB']);
  assert.deepEqual([by('big', 'cpu').direction, by('big', 'cpu').suggested], ['down', '1']);
  assert.deepEqual([by('tight', 'memory').direction, by('tight', 'memory').suggested], ['up', '1536MiB']);
  assert.deepEqual([by('tight', 'cpu').direction, by('tight', 'cpu').suggested], ['up', '3']);
  assert.equal(r.some((x) => x.name === 'new'), false);
  assert.equal(by('big', 'memory').serverId, 'lab');
  assert.equal(memorySize(100), '256MiB');
  assert.equal(memorySize(2000), '2GiB');
});

test('sustained usage fires after the rule minutes, once, and resolves when it ends or the workload stops', () => {
  const tr = createSustainedTracker(), rules = { ...DEFAULT_RULES, instanceCpuSustained: { enabled: true, thresholdPct: 90, thresholdMinutes: 15 } };
  const snap = (cpuPercent, status = 'Running', memoryUsed = 100 * MiB) => ({ nodes: snapshot.nodes, workloads: [{ id: 'w', name: 'web', nodeId: 'node-a', status, cpuPercent, cpuAllocated: 2, memoryUsed, memoryAllocated: 1024 * MiB }] });
  assert.deepEqual(tr.observe(snap(95), rules, T0), []);
  assert.deepEqual(tr.observe(snap(99), rules, T0 + 10 * 60000), []);
  const fire = tr.observe(snap(96), rules, T0 + 15 * 60000);
  assert.equal(fire.length, 1);
  assert.deepEqual([fire[0].rule, fire[0].state, fire[0].severity, fire[0].key], ['instance-cpu-sustained', 'firing', 'warning', 'cpu:w']);
  assert.equal(fire[0].title, 'web: CPU above 90% of its limit for 15 minutes');
  assert.match(fire[0].message, /Averaging 97% of its 2-CPU limit/);
  assert.deepEqual(tr.observe(snap(97), rules, T0 + 20 * 60000), []);
  assert.equal(tr.active().length, 1);
  const done = tr.observe(snap(40), rules, T0 + 21 * 60000);
  assert.deepEqual(done.map((e) => e.state), ['resolved']);
  // A dip resets the clock; a stopped workload resolves a firing alert.
  tr.observe(snap(95), rules, T0 + 30 * 60000); tr.observe(snap(95), rules, T0 + 50 * 60000);
  assert.deepEqual(tr.observe(snap(null, 'Stopped'), rules, T0 + 51 * 60000).map((e) => e.state), ['resolved']);
  // Memory: 96% of 1 GiB for 10 minutes. A disabled rule tracks nothing.
  tr.observe(snap(10, 'Running', 990 * MiB), rules, T0 + 60 * 60000);
  assert.equal(tr.observe(snap(10, 'Running', 990 * MiB), rules, T0 + 70 * 60000)[0].rule, 'instance-memory-sustained');
  const off = createSustainedTracker();
  off.observe(snap(99), { ...rules, instanceCpuSustained: { ...rules.instanceCpuSustained, enabled: false } }, T0);
  assert.deepEqual(off.observe(snap(99), { ...rules, instanceCpuSustained: { ...rules.instanceCpuSustained, enabled: false } }, T0 + DAY), []);
});

test('forecast alerts: warning within the rule, critical within 3 days, resolved with some slack', () => {
  const fa = createForecastAlerts(), rule = { enabled: true, thresholdDays: 14 };
  const f = (daysToFull) => [{ kind: 'pool', id: 'p', name: 'default', node: 'member-a', current: 80, perDay: 2, daysToFull }];
  assert.deepEqual(fa.evaluate(f(30), rule), []);
  const warn = fa.evaluate(f(10), rule);
  assert.deepEqual([warn[0].severity, warn[0].state], ['warning', 'firing']);
  assert.equal(warn[0].title, 'Storage pool default (member-a) forecast to fill in about 10 days');
  assert.deepEqual(fa.evaluate(f(9), rule), []);
  assert.deepEqual(fa.evaluate(f(2), rule).map((e) => e.severity), ['critical']);
  assert.deepEqual(fa.evaluate(f(16), rule), []); // within 1.25 × 14 days: still firing
  assert.deepEqual(fa.evaluate(f(20), rule).map((e) => e.state), ['resolved']);
  fa.evaluate(f(5), rule);
  assert.deepEqual(fa.evaluate([], rule).map((e) => e.state), ['resolved']);
});

test('GET /api/insights needs sign-in and returns what the server computed', async (t) => {
  const body = { generatedAt: 'x', forecasts: [], rightsizing: [], active: [] };
  const server = http.createServer(createHandler({ getState: () => ({}), getInsights: () => body, username: 'viewer', password: 'very-secret-password' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/api/insights`)).status, 401);
  const res = await fetch(`${base}/api/insights`, { headers: { authorization: `Basic ${Buffer.from('viewer:very-secret-password').toString('base64')}` } });
  assert.deepEqual(await res.json(), body);
});
