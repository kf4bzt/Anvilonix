import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {integration} from './_integration.js';
import {buildReport, reportSettingsInput, createWeeklyReport, failureReason} from '../lib/weeklyReport.js';
import {createApp} from '../app.js';

const NOW = Date.UTC(2026, 10, 23, 8), H = 3600000, D = 24 * H, iso = (t) => new Date(t).toISOString();

test('a busy week: worst uptime first, outages, alerts, capacity, right-sizing, backups, updates', () => {
  const r = buildReport({labName: 'Home lab', now: NOW,
    services: {services: [{name: 'RustFS', uptime: {'7d': 99.97}}, {name: 'Gitea', uptime: {'7d': 98.2}}, {name: 'Nextcloud', uptime: {'7d': 100}}],
      incidents: [{name: 'Gitea', start: iso(NOW - 2 * D), end: iso(NOW - 2 * D + 72 * 60000)}, {name: 'RustFS', start: iso(NOW - 3 * D), end: iso(NOW - 3 * D + 5 * 60000), maintenance: true}]},
    alerts: {history: [{state: 'firing', severity: 'critical', at: iso(NOW - D)}, {state: 'firing', severity: 'warning', at: iso(NOW - 2 * D)}, {state: 'resolved', severity: 'warning', at: iso(NOW - D)}, {state: 'firing', severity: 'warning', at: iso(NOW - 9 * D)}], active: [{severity: 'warning'}]},
    insights: {forecasts: [{kind: 'pool', name: 'default', daysToFull: 18.4}, {kind: 'disk', name: 'web', daysToFull: 45}], rightsizing: [{name: 'web', resource: 'memory', current: '8GiB', suggested: '1536MiB'}]},
    backups: {coverage: [{instance: 'web', coverage: 'stored'}, {instance: 'db', coverage: 'missing'}, {instance: 'x', coverage: 'unmapped'}], runs: [{status: 'failed', finishedAt: iso(NOW - D)}, {status: 'failed', finishedAt: iso(NOW - 10 * D)}]},
    schedules: [{name: 'Sunday patching', lastRun: {status: 'succeeded', endedAt: iso(NOW - D)}}, {name: 'Old', lastRun: {status: 'failed', endedAt: iso(NOW - 20 * D)}}],
  });
  assert.equal(r.title, 'Weekly lab report: Home lab');
  assert.equal(r.severity, 'warning');
  assert.deepEqual(r.message.split('\n'), [
    'Uptime (7 days): Gitea 98.2% (1 outage, 1 h 12 min down), RustFS 99.97%; 1 other 100%.',
    'Alerts: 2 raised (1 critical); 1 active now.',
    'Capacity: pool default full in ~18 days.',
    'Right-sizing: 1 suggestion (web memory 8GiB→1536MiB).',
    'Backups: 1 of 2 instances have one; none for db; 1 run failed this week.',
    'Updates: Sunday patching updated.',
  ]);
});

test('a quiet week is info; missing sources are said, never reported as fine; long reports are cut', () => {
  const quiet = buildReport({now: NOW, services: {services: [{name: 'A', uptime: {'7d': 100}}], incidents: []}, alerts: {history: [], active: []}, insights: {forecasts: [], rightsizing: []}, backups: {coverage: [{instance: 'web', coverage: 'stored'}], runs: []}});
  assert.equal(quiet.severity, 'info');
  assert.equal(quiet.title, 'Weekly lab report');
  assert.match(quiet.message, /all 1 service 100%/);
  assert.match(quiet.message, /Alerts: none this week/);
  const blind = buildReport({now: NOW, services: null, alerts: null});
  assert.match(blind.message, /Uptime: Monitoring was not reachable/);
  assert.match(blind.message, /Alerts: Incus Control was not reachable/);
  const many = buildReport({now: NOW, alerts: {history: [], active: []}, services: {services: Array.from({length: 60}, (_, i) => ({name: `service-with-a-long-name-${i}`, uptime: {'7d': 90}})), incidents: []},
    insights: {forecasts: [], rightsizing: Array.from({length: 40}, (_, i) => ({name: `instance-${i}`, resource: 'memory', current: '8GiB', suggested: '1GiB'}))}});
  assert.ok(many.message.length <= 1000);
  assert.match(many.message, /and 57 more/);
});

test('settings are validated; the report is sent when due and a late one waits a week', async (t) => {
  for (const bad of [{day: 7}, {time: '8:00'}, {timeZone: 'Nowhere/City'}, {enabled: 'yes'}]) assert.throws(() => reportSettingsInput({day: 1, time: '08:00', timeZone: 'UTC', enabled: true, ...bad}), (e) => e.statusCode === 400);
  const dataDir = await mkdtemp(join(tmpdir(), 'report-')); t.after(() => rm(dataDir, {recursive: true, force: true}));
  let now = NOW; const sent = [];
  const w = createWeeklyReport({dataDir, clock: () => now, log: () => {}, gather: async () => ({alerts: {history: [], active: []}, services: {services: [], incidents: []}}), send: async (r) => { sent.push(r); return {delivered: true}; }});
  const s = await w.update(reportSettingsInput({day: 1, time: '08:00', timeZone: 'UTC', enabled: true}));
  assert.equal(s.nextRunAt, '2026-11-30T08:00:00.000Z');
  now = Date.parse('2026-11-30T08:00:30Z'); await w.tick();
  assert.equal(sent.length, 1);
  assert.deepEqual([(await w.load()).nextRunAt, (await w.load()).lastSent.delivered], ['2026-12-07T08:00:00.000Z', true]);
  now = Date.parse('2026-12-07T15:00:00Z'); await w.tick();
  assert.equal(sent.length, 1, 'seven hours late: skipped');
  assert.equal((await w.load()).nextRunAt, '2026-12-14T08:00:00.000Z');
});

test('a failed delivery is recorded with the reason, never left as "not sent yet"', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'report-fail-')); t.after(() => rm(dataDir, {recursive: true, force: true}));
  let failure = Object.assign(new Error('Upstream HTTP 502'), {status: 502, upstreamMessage: 'Delivery failed: the destination did not accept the message'});
  const w = createWeeklyReport({dataDir, clock: () => NOW, log: () => {}, gather: async () => ({alerts: {history: [], active: []}}), send: async () => { throw failure; }});
  const r = await w.sendNow();
  assert.deepEqual([r.delivered, r.reason], [false, 'Incus Control: Delivery failed: the destination did not accept the message']);
  assert.deepEqual([(await w.load()).lastSent.delivered, (await w.load()).lastSent.reason], [false, r.reason]);
  assert.match(failureReason({status: 401}), /refused the saved API token/);
  assert.match(failureReason({status: 404}), /Update Incus Control/);
  assert.match(failureReason(new Error('fetch failed')), /not reachable \(fetch failed\)/);
});

test('certificates: those near expiry first and a concern; otherwise the next one due', () => {
  const svc = (certificates) => ({services: [{name: 'A', uptime: {'7d': 100}}], incidents: [], certificates});
  const near = buildReport({now: NOW, alerts: {history: [], active: []}, services: svc([{name: 'Wiki', level: 'ok', daysLeft: 70}, {name: 'Gitea', level: 'warning', daysLeft: 9.6}, {name: 'Old', level: 'critical', daysLeft: -2}, {name: 'NAS', level: 'error', daysLeft: null}])});
  assert.equal(near.message.split('\n')[1], 'Certificates: Old expired, Gitea expires in 9 days; 1 could not be read.');
  assert.equal(near.severity, 'warning');
  const fine = buildReport({now: NOW, alerts: {history: [], active: []}, services: svc([{name: 'Wiki', level: 'ok', daysLeft: 70.2}, {name: 'Gitea', level: 'ok', daysLeft: 45}])});
  assert.equal(fine.message.split('\n')[1], 'Certificates: all 2 valid; next Gitea in 45 days.');
  assert.equal(fine.severity, 'info');
  assert.equal(buildReport({now: NOW, alerts: {history: [], active: []}, services: svc([])}).message.includes('Certificates'), false);
});

integration('routes: preview and send need the saved token; settings round-trip', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'report-routes-')); t.after(() => rm(dataDir, {recursive: true, force: true}));
  const TOKEN = `anx_${'a'.repeat(12)}_${'b'.repeat(43)}`, notes = [];
  let failNotes = false;
  const factory = (url, o = {}) => ({login: async () => ({username: 'alice', role: 'admin'}), request: async (p, opts = {}) => {
    if (o.authorization) { if (p === '/api/me') return {username: 'token:Auto', role: 'operator'}; if (p === '/api/alerts') return {history: [], active: []}; if (p === '/api/notifications') { if (failNotes) throw Object.assign(new Error('Upstream HTTP 502'), {status: 502, upstreamMessage: 'Delivery failed: ntfy said no'}); notes.push(JSON.parse(opts.body)); return {delivered: true}; } return []; }
    if (p === '/api/me') return {username: 'alice', role: 'admin'};
    return [];
  }});
  const agent = request.agent(createApp({sessionSecret: 's'.repeat(48), controlUrl: 'https://control', dataDir, apps: {}}, {clientFactory: factory}));
  await agent.post('/api/auth/login').send({username: 'alice', password: 'pw'}).expect(200);
  assert.equal((await agent.get('/api/workspace/weekly-report').expect(200)).body.tokenSet, false);
  assert.match((await agent.post('/api/workspace/weekly-report/preview').expect(409)).body.error, /operator API token/);
  await agent.put('/api/workspace/update-schedules/token').send({token: TOKEN}).expect(200);
  const p = (await agent.post('/api/workspace/weekly-report/preview').expect(200)).body;
  assert.equal(p.title, 'Weekly lab report');
  assert.match(p.message, /Alerts: none this week/);
  const sent = (await agent.post('/api/workspace/weekly-report/send').expect(200)).body;
  assert.equal(sent.delivered, true);
  assert.equal(notes[0].title, 'Weekly lab report');
  const saved = (await agent.put('/api/workspace/weekly-report').send({day: 1, time: '08:00', timeZone: 'UTC', enabled: true}).expect(200)).body;
  assert.equal(saved.enabled, true); assert.ok(saved.nextRunAt);
  assert.equal(saved.lastSent.delivered, true);
  // Control failing to deliver: still 200, with the reason, and recorded.
  failNotes = true;
  const failed = (await agent.post('/api/workspace/weekly-report/send').expect(200)).body;
  assert.deepEqual([failed.delivered, failed.reason], [false, 'Incus Control: Delivery failed: ntfy said no']);
  assert.equal((await agent.get('/api/workspace/weekly-report').expect(200)).body.lastSent.reason, failed.reason);
});

test('backup sizes near or over their transfer limit are a concern in the report', () => {
  const backups = {coverage: [{instance: 'gitlab', coverage: 'stored'}], runs: [], sizeTrends: [
    {instance: 'gitlab', limitGiB: 40, percent: 86, daysToLimit: 12.4, overLimitAt: null},
    {instance: 'wiki', limitGiB: 10, percent: 40, daysToLimit: null, overLimitAt: null},
    {instance: 'nextcloud', limitGiB: 24, percent: null, daysToLimit: null, overLimitAt: '2026-11-24T17:00:00Z'}]};
  const r = buildReport({backups, now: Date.UTC(2026, 10, 25)});
  assert.match(r.message, /Backup sizes: gitlab at 86% of its 40 GiB limit, full in about 12 days; nextcloud went over its 24 GiB limit\. Raise the limit/);
  assert.equal(r.message.includes('wiki at'), false);
  assert.notEqual(r.severity, 'info');
  assert.equal(buildReport({backups: {...backups, sizeTrends: [backups.sizeTrends[1]]}, now: Date.UTC(2026, 10, 25)}).message.includes('Backup sizes'), false);
});
