import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupSizeAlerts, DEFAULT_RULES } from '../lib/alertRules.js';
import { createAlertStore } from '../lib/alertStore.js';
import { createAlertEvaluator } from '../lib/alertEvaluator.js';

const GiB = 1024 ** 3;
const trend = (o) => ({ sourceId: 'src', instance: 'gitlab', limitGiB: 40, latestBytes: 20 * GiB, percent: 50, growthBytesPerDay: null, daysToLimit: null, overLimitAt: null, ...o });
const server = () => 'lab';

test('size alerts: threshold, growth forecast, critical near or over the limit, rule switch', () => {
  assert.equal(DEFAULT_RULES.backupSizeLimit.thresholdPct, 80);
  assert.deepEqual(backupSizeAlerts([trend()], {}, server), []);
  const [warn] = backupSizeAlerts([trend({ latestBytes: 34 * GiB, percent: 85, growthBytesPerDay: 0.5 * GiB, daysToLimit: 12 })], {}, server);
  assert.deepEqual([warn.key, warn.severity, warn.title], ['lab:backup-size-limit:src/gitlab', 'warning', 'Backup nearing its transfer limit: gitlab']);
  assert.match(warn.message, /34\.0 GiB, 85% of its 40 GiB transfer limit, growing about 0\.5 GiB a day; at this rate it reaches the limit in about 12 days/);
  assert.equal(backupSizeAlerts([trend({ percent: 60, daysToLimit: 10, growthBytesPerDay: GiB })], {}, server)[0].severity, 'warning', 'growing fast, though under the threshold');
  assert.equal(backupSizeAlerts([trend({ percent: 96 })], {}, server)[0].severity, 'critical');
  assert.equal(backupSizeAlerts([trend({ percent: 70, daysToLimit: 2.5, growthBytesPerDay: GiB })], {}, server)[0].severity, 'critical');
  const [over] = backupSizeAlerts([trend({ latestBytes: null, percent: null, overLimitAt: '2026-11-24T17:26:49Z' })], {}, server);
  assert.deepEqual([over.severity, over.title], ['critical', 'Backup over its transfer limit: gitlab']);
  assert.equal(backupSizeAlerts([trend({ percent: 85 })], { rules: { backupSizeLimit: { enabled: true, thresholdPct: 90 } } }, server).length, 0);
  assert.equal(backupSizeAlerts([trend({ percent: 99 })], { rules: { backupSizeLimit: { enabled: false } } }, server).length, 0);
  assert.equal(backupSizeAlerts([{ instance: 'x' }, null], {}, server).length, 0, 'malformed entries are skipped');
});

test('the evaluator raises and resolves size alerts from Backups, mapped to the Control server, and keeps them while Backups is unreachable', async () => {
  const alertStore = createAlertStore(join(await mkdtemp(join(tmpdir(), 'size-')), 'a.json'));
  let status = { sources: [{ id: 'src', apiUrl: 'https://lab:8443', fingerprint: 'AA' }], resources: [], sizeTrends: [trend({ percent: 86, latestBytes: 34.4 * GiB })] };
  const pushed = [];
  const ev = createAlertEvaluator({ listServers: async () => [{ id: 'lab', name: 'Lab', apiUrl: 'https://lab:8443', fingerprint: 'AA' }], gather: async () => ({ serverId: 'lab', serverName: 'Lab', reachable: true, pools: [], instances: [], members: [] }), alertStore, clock: () => 1000,
    fetchAnvilonixStatus: async () => status, getAnvilonixUrl: () => 'http://backups', getAnvilonixStatusToken: () => 't', push: async (e) => { pushed.push([e.rule, e.state]); } });
  await ev.tick();
  assert.deepEqual((await alertStore.snapshot()).active.map((a) => a.key), ['lab:backup-size-limit:src/gitlab']);
  status = null; await ev.tick();
  assert.equal((await alertStore.snapshot()).active.length, 1, 'kept while Backups does not answer');
  status = { sources: [], resources: [], sizeTrends: [trend({ percent: 40 })] }; await ev.tick();
  assert.equal((await alertStore.snapshot()).active.length, 0);
  assert.deepEqual(pushed, [['backup-size-limit', 'firing'], ['backup-size-limit', 'resolved']]);
});
