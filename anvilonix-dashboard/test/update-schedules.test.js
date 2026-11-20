import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {integration} from './_integration.js';
import {nextOccurrence, scheduleInput, createScheduleStore, createUpdateScheduler} from '../lib/updateSchedules.js';
import {createApp} from '../app.js';

const TOKEN = `anx_${'a'.repeat(12)}_${'b'.repeat(43)}`;
const dir = async (t) => { const d = await mkdtemp(join(tmpdir(), 'sched-')); t.after(() => rm(d, {recursive: true, force: true})); return d; };

test('next run: weekday and time in the schedule\'s time zone, across daylight saving', () => {
  // Thursday 2026-11-19 12:00 UTC. Sunday 03:00 in New York (EST, UTC-5) is 2026-11-22 08:00 UTC.
  const thu = Date.UTC(2026, 10, 19, 12);
  assert.equal(new Date(nextOccurrence({days: [0], time: '03:00', timeZone: 'America/New_York'}, thu)).toISOString(), '2026-11-22T08:00:00.000Z');
  assert.equal(new Date(nextOccurrence({days: [0], time: '03:00', timeZone: 'UTC'}, thu)).toISOString(), '2026-11-22T03:00:00.000Z');
  // The same day, later: Thursday 18:30 in Berlin (CET, UTC+1) is 17:30 UTC.
  assert.equal(new Date(nextOccurrence({days: [4], time: '18:30', timeZone: 'Europe/Berlin'}, thu)).toISOString(), '2026-11-19T17:30:00.000Z');
  // Already past today: the next week.
  assert.equal(new Date(nextOccurrence({days: [4], time: '06:00', timeZone: 'UTC'}, thu)).toISOString(), '2026-11-26T06:00:00.000Z');
  // Summer time: Sunday 2026-07-05 03:00 New York (EDT, UTC-4) is 07:00 UTC.
  assert.equal(new Date(nextOccurrence({days: [0], time: '03:00', timeZone: 'America/New_York'}, Date.UTC(2026, 6, 2))).toISOString(), '2026-07-05T07:00:00.000Z');
});

test('schedule input is validated', () => {
  const ok = {name: 'Sunday patching', serverId: 'lab', days: [6, 0], time: '03:15', timeZone: 'Europe/London'};
  assert.deepEqual(scheduleInput(ok), {...ok, days: [0, 6], enabled: true});
  for (const bad of [{name: ''}, {serverId: 'a b'}, {days: []}, {days: [7]}, {days: [1, 1]}, {time: '25:00'}, {time: '3:00'}, {timeZone: 'Mars/Olympus'}, {enabled: 'yes'}])
    assert.throws(() => scheduleInput({...ok, ...bad}), (e) => e.statusCode === 400, JSON.stringify(bad));
});

test('the token is stored encrypted and readable only with the session secret', async (t) => {
  const d = await dir(t);
  const s = createScheduleStore(d, {secret: 'x'.repeat(48)});
  await s.setToken({token: TOKEN, name: 'token:Scheduler', role: 'operator'});
  assert.equal((await readFile(join(d, 'update-schedules.json'), 'utf8')).includes(TOKEN), false);
  assert.equal((await createScheduleStore(d, {secret: 'x'.repeat(48)}).token()).token, TOKEN);
  assert.equal(await createScheduleStore(d, {secret: 'y'.repeat(48)}).token(), null);
});

// A fake Control and Hosts recording what the scheduler does.
function fakes({review, finalStatus = 'succeeded'} = {}) {
  const calls = [];
  const control = {request: async (p, o = {}) => { calls.push(['control', o.method || 'GET', p, o.body ? JSON.parse(o.body) : undefined]); if (p === '/api/maintenance') return {id: 'w1'}; return {ok: true}; }};
  let polls = 0;
  const hosts = {request: async (p, o = {}) => {
    calls.push(['hosts', o.method || 'GET', p, o.body ? JSON.parse(o.body) : undefined]);
    if (p === '/api/runs/os-update') return {id: 'r1', status: 'running'};
    if (p === '/api/runs/r1') return {run: {id: 'r1', status: ++polls < 2 ? 'running' : finalStatus}};
    return {};
  }};
  const prepare = async () => review ?? {ready: true, revision: 'rev1', skip: [], problems: [], members: [{member: 'a', pending: 4, rebootRequired: false}, {member: 'b', pending: 0, rebootRequired: true}]};
  return {calls, control, hosts, prepare};
}
async function setup(t, opts) {
  let now = Date.UTC(2026, 10, 22, 3); // Sunday 03:00 UTC
  const store = createScheduleStore(await dir(t), {secret: 's'.repeat(48), clock: () => now});
  await store.setToken({token: TOKEN, name: 'token:Scheduler', role: 'operator'});
  const f = fakes(opts);
  const scheduler = createUpdateScheduler({store, controlUrl: 'https://control', clientFactory: (url, o) => { assert.equal(o.authorization, `Bearer ${TOKEN}`); return f.control; }, getHostsClient: () => f.hosts, clock: () => now, sleep: async () => {}, log: () => {}, prepare: f.prepare});
  const s = await store.create({name: 'Sunday', serverId: 'lab', days: [0], time: '03:00', timeZone: 'UTC', enabled: true}, 'alice');
  return {store, scheduler, f, s, setNow: (v) => { now = v; }};
}

test('a due schedule scans, opens a window, runs, ends the window early and reports', async (t) => {
  const {store, scheduler, f, s, setNow} = await setup(t);
  assert.equal(s.nextRunAt, '2026-11-29T03:00:00.000Z');
  setNow(Date.parse('2026-11-29T03:00:10Z'));
  await scheduler.tick();
  const got = f.calls.map(([who, m, p]) => `${who} ${m} ${p}`);
  assert.deepEqual(got, ['hosts POST /api/scan', 'control POST /api/maintenance', 'hosts POST /api/runs/os-update', 'hosts GET /api/runs/r1', 'hosts GET /api/runs/r1', 'control POST /api/notifications', 'control POST /api/maintenance/w1/end']);
  assert.deepEqual(f.calls[1][3], {scope: {kind: 'server', serverId: 'lab'}, durationMinutes: 150, reason: 'Scheduled updates: Sunday'});
  assert.deepEqual(f.calls[2][3], {connection: 'lab', revision: 'rev1', skip: [], user: 'scheduler'});
  assert.equal(f.calls[5][3].severity, 'info');
  const after = await store.get(s.id);
  assert.deepEqual([after.lastRun.status, after.lastRun.runId, after.nextRunAt], ['succeeded', 'r1', '2026-12-06T03:00:00.000Z']);
  assert.match(after.lastRun.message, /Updated a, b/);
});

test('problems in the review skip the run and warn; nothing pending runs nothing', async (t) => {
  const a = await setup(t, {review: {ready: false, problems: ['Ceph reports HEALTH_WARN.'], members: [], skip: []}});
  await a.scheduler.runNow(a.s);
  assert.equal(a.f.calls.some(([, , p]) => p === '/api/maintenance' || p === '/api/runs/os-update'), false);
  assert.deepEqual([(await a.store.get(a.s.id)).lastRun.status, a.f.calls.at(-1)[3].severity], ['skipped', 'warning']);
  assert.match((await a.store.get(a.s.id)).lastRun.message, /HEALTH_WARN/);
  const b = await setup(t, {review: {ready: true, revision: 'r', skip: [], problems: [], members: [{member: 'a', pending: 0, rebootRequired: false}]}});
  await b.scheduler.runNow(b.s);
  assert.equal((await b.store.get(b.s.id)).lastRun.status, 'nothing-to-do');
  assert.equal(b.f.calls.some(([, , p]) => p === '/api/notifications'), false, 'nothing to report');
});

test('a failed run is critical, and the window still ends', async (t) => {
  const {store, scheduler, f, s} = await setup(t, {finalStatus: 'failed'});
  await scheduler.runNow(s);
  assert.equal((await store.get(s.id)).lastRun.status, 'failed');
  assert.equal(f.calls.find(([, , p]) => p === '/api/notifications')[3].severity, 'critical');
  assert.equal(f.calls.at(-1)[2], '/api/maintenance/w1/end');
});

test('a run more than an hour late is recorded as missed and not started', async (t) => {
  const {store, scheduler, f, s, setNow} = await setup(t);
  setNow(Date.parse('2026-11-29T05:00:00Z'));
  await scheduler.tick();
  assert.equal(f.calls.length, 0);
  const after = await store.get(s.id);
  assert.deepEqual([after.lastRun.status, after.nextRunAt], ['missed', '2026-12-06T03:00:00.000Z']);
});

integration('routes: administrators save an operator token and manage schedules', async (t) => {
  const d = await dir(t);
  const control = (url, o = {}) => ({login: async () => ({username: 'alice', role: 'admin'}), request: async (p) => {
    if (o.authorization) { if (o.authorization !== `Bearer ${TOKEN}`) throw Object.assign(new Error('x'), {status: 401}); return {username: 'token:Scheduler', role: p === '/api/me' ? 'operator' : 'operator'}; }
    if (p === '/api/me') return {username: 'alice', role: 'admin'};
    if (p === '/api/servers') return [{id: 'lab', name: 'Lab'}];
    return [];
  }});
  const app = createApp({sessionSecret: 's'.repeat(48), controlUrl: 'https://control', dataDir: d, hostsUrl: 'http://hosts', hostsToken: 'h'.repeat(40), apps: {}}, {clientFactory: control});
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({username: 'alice', password: 'pw'}).expect(200);
  assert.deepEqual((await agent.get('/api/workspace/update-schedules').expect(200)).body.token, {set: false});
  await agent.put('/api/workspace/update-schedules/token').send({token: 'nope'}).expect(400);
  assert.match((await agent.put('/api/workspace/update-schedules/token').send({token: `anx_${'c'.repeat(12)}_${'d'.repeat(43)}`}).expect(400)).body.error, /rejected that token/);
  await agent.put('/api/workspace/update-schedules/token').send({token: TOKEN}).expect(200);
  const created = (await agent.post('/api/workspace/update-schedules').send({name: 'Sunday', serverId: 'lab', days: [0], time: '03:00', timeZone: 'UTC'}).expect(201)).body;
  assert.equal(created.serverName, 'Lab');
  await agent.post('/api/workspace/update-schedules').send({name: 'X', serverId: 'nope', days: [0], time: '03:00', timeZone: 'UTC'}).expect(400);
  assert.equal((await agent.put(`/api/workspace/update-schedules/${created.id}`).send({enabled: false}).expect(200)).body.nextRunAt, null);
  const list = (await agent.get('/api/workspace/update-schedules').expect(200)).body;
  assert.deepEqual([list.token.name, list.schedules.length, list.hostsConfigured], ['token:Scheduler', 1, true]);
  await agent.delete(`/api/workspace/update-schedules/${created.id}`).expect(200);
});
integration('schedule route errors are JSON with a message', async (t) => {
  const d = await dir(t);
  const app = createApp({sessionSecret: 's'.repeat(48), controlUrl: 'https://control', dataDir: d, apps: {}}, {clientFactory: () => ({login: async () => ({username: 'alice', role: 'admin'}), request: async (p) => (p === '/api/me' ? {username: 'alice', role: 'admin'} : [])})});
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({username: 'alice', password: 'pw'}).expect(200);
  const r = await agent.post('/api/workspace/update-schedules').send({name: '', serverId: 'lab', days: [0], time: '03:00', timeZone: 'UTC'}).expect(400);
  assert.match(r.body.error, /Name/);
});
