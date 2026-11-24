import test from 'node:test';
import assert from 'node:assert/strict';
import { sizeTrends, growthPerDay } from '../lib/sizeTrend.js';

const GB = 1e9, DAY = 86400000, NOW = Date.UTC(2026, 10, 24, 12);
const run = (daysAgo, bytes, extra = {}) => ({ sourceId: 'src', instance: 'gitlab', status: 'success', bytes, startedAt: new Date(NOW - daysAgo * DAY - 1800000).toISOString(), finishedAt: new Date(NOW - daysAgo * DAY).toISOString(), coverage: { scope: 'full', includeSnapshots: false }, ...extra });
const schedule = { enabled: true, destinationMode: 's3', archiveLimitGiB: 40, scope: 'full', includeSnapshots: false };

test('growth needs three runs over two days', () => {
  assert.equal(growthPerDay([{ t: 0, bytes: 1 }, { t: DAY * 5, bytes: 2 }]), null);
  assert.equal(growthPerDay([{ t: 0, bytes: 1 }, { t: DAY / 2, bytes: 2 }, { t: DAY, bytes: 3 }]), null);
  assert.equal(growthPerDay([0, 1, 2, 3].map((d) => ({ t: d * DAY, bytes: 10 + d * 2 }))), 2);
});

test('percent of the limit, growth per day and days until the limit', () => {
  const runs = [run(9, 30 * GB), run(6, 31.5 * GB), run(3, 33 * GB), run(0, 34.5 * GB)];
  const [t] = sizeTrends({ schedules: { 'src gitlab': schedule }, runs, now: NOW });
  assert.equal(t.instance, 'gitlab'); assert.equal(t.limitGiB, 40); assert.equal(t.samples, 4);
  assert.equal(t.latestBytes, 34.5 * GB); assert.equal(t.percent, 80.3);
  assert.equal(t.growthBytesPerDay, 0.5 * GB);
  assert.equal(t.daysToLimit, 16.9); // (42.95 GB - 34.5 GB) / 0.5 GB a day
  assert.equal(t.overLimitAt, null);
});

test('only the schedule\'s current coverage counts; failures, other instances and unlimited schedules are left out', () => {
  const runs = [run(5, 80 * GB, { coverage: { scope: 'full', includeSnapshots: true } }), run(4, 20 * GB, { status: 'failed' }), run(3, 30 * GB), run(2, 99 * GB, { instance: 'wiki' })];
  const trends = sizeTrends({ schedules: { 'src gitlab': schedule, 'src local': { enabled: true }, 'src paused': { ...schedule, enabled: false } }, runs, now: NOW });
  assert.equal(trends.length, 1);
  assert.deepEqual([trends[0].latestBytes, trends[0].samples, trends[0].growthBytesPerDay, trends[0].daysToLimit], [30 * GB, 1, null, null]);
});

test('a newest run stopped over the limit is reported, until a later run succeeds', () => {
  const stopped = run(1, 0, { status: 'needs-review', safetyReason: 'Export stopped: Streaming archive exceeds its reviewed bound (24 GiB). Incus still showed an export running' });
  let [t] = sizeTrends({ schedules: { 'src gitlab': { ...schedule, archiveLimitGiB: 24 } }, runs: [run(3, 20 * GB), stopped], now: NOW });
  assert.equal(t.overLimitAt, stopped.finishedAt);
  [t] = sizeTrends({ schedules: { 'src gitlab': { ...schedule, archiveLimitGiB: 100 } }, runs: [run(3, 20 * GB), stopped, run(0, 34 * GB)], now: NOW });
  assert.equal(t.overLimitAt, null); assert.equal(t.percent, 31.7);
  [t] = sizeTrends({ schedules: { 'src gitlab': schedule }, runs: [stopped], now: NOW });
  assert.deepEqual([t.overLimitAt, t.latestBytes, t.percent], [stopped.finishedAt, null, null]);
});
