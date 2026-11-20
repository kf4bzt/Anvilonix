// Scheduled OS updates: at a chosen weekday and time, for one Incus connection, the
// Dashboard does what an administrator does by hand, unattended:
//   1. scan the connection's hosts (Anvilonix Hosts),
//   2. prepare the same review as the Updates panel (members online, evacuation capacity,
//      Ceph health, skipping the member Anvilonix Hosts runs on) and stop if it finds problems,
//   3. skip the run when no host has pending updates or needs a reboot,
//   4. open a maintenance window for the connection, so the update pages nobody,
//   5. start the rolling update, wait for it to end, then end the window early,
//   6. report through Incus Control's alert destination (ntfy, Slack, ...).
// It acts in Incus Control through an operator API token an administrator saves here
// (stored encrypted with the Dashboard's session secret), never through a person's session.
import {readFile, writeFile, rename, mkdir} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {randomUUID, createCipheriv, createDecipheriv, randomBytes, scryptSync} from 'node:crypto';
import {prepareOsUpdateReview} from './hosts.js';

const bad = (message, statusCode = 400) => Object.assign(new Error(message), {statusCode, expose: true});
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} '&.,()_-]{0,47}$/u;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const TOKEN = /^anx_[a-f0-9]{12}_[A-Za-z0-9_-]{43}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export const MAX_SCHEDULES = 20;
const MISSED_AFTER = 60 * 60000; // a run more than an hour late (the Dashboard was down) is skipped
const POLL_MS = 30000;

// --- Time ---------------------------------------------------------------------------------

export function validTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', {timeZone: tz}); return typeof tz === 'string' && tz.length <= 64; } catch { return false; }
}
function parts(t, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short'}).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return {y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday)};
}
// The instant at a wall-clock time in a time zone (daylight saving handled by re-checking).
function zoned(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const offset = (t) => { const p = parts(t, tz); return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi) - Math.floor(t / 60000) * 60000; };
  const first = guess - offset(guess);
  return guess - offset(first);
}
// The next time after `after` on one of `days` (0 = Sunday) at `time` in `timeZone`.
export function nextOccurrence({days, time, timeZone}, after) {
  const [, hh, mm] = TIME.exec(time);
  for (let i = 0; i <= 8; i++) {
    const p = parts(after + i * 86400000, timeZone);
    if (!days.includes(p.wd)) continue;
    const at = zoned(p.y, p.mo, p.d, +hh, +mm, timeZone);
    if (at > after) return at;
  }
  return null;
}

// --- Store --------------------------------------------------------------------------------

export function scheduleInput(body, current = {}) {
  const name = typeof body?.name === 'string' ? body.name.trim() : current.name;
  if (!NAME.test(name || '')) throw bad('Name: 1 to 48 letters, numbers, spaces or simple punctuation');
  const serverId = body?.serverId ?? current.serverId;
  if (!ID.test(serverId || '')) throw bad('Choose a connection');
  const days = body?.days ?? current.days;
  if (!Array.isArray(days) || !days.length || days.length > 7 || !days.every(d => Number.isInteger(d) && d >= 0 && d <= 6) || new Set(days).size !== days.length) throw bad('Choose at least one day');
  const time = body?.time ?? current.time;
  if (!TIME.test(time || '')) throw bad('Time: HH:MM, 24-hour');
  const timeZone = body?.timeZone ?? current.timeZone;
  if (!validTimeZone(timeZone)) throw bad('Unknown time zone');
  const enabled = body?.enabled ?? current.enabled ?? true;
  if (typeof enabled !== 'boolean') throw bad('enabled must be true or false');
  return {name, serverId, days: [...days].sort(), time, timeZone, enabled};
}

export function createScheduleStore(dataDir, {secret, clock = Date.now}) {
  const file = join(dataDir, 'update-schedules.json');
  const key = scryptSync(String(secret), 'anvilonix-dashboard-scheduler-v1', 32);
  let cache = null, chain = Promise.resolve();
  async function load() {
    if (cache) return cache;
    try { const raw = JSON.parse(await readFile(file, 'utf8')); cache = {schedules: Array.isArray(raw.schedules) ? raw.schedules : [], token: raw.token || null}; }
    catch { cache = {schedules: [], token: null}; }
    return cache;
  }
  async function save(next) {
    await mkdir(dirname(file), {recursive: true});
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', {mode: 0o600});
    await rename(tmp, file);
    cache = next;
  }
  const serial = fn => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
  const seal = (value) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); const data = Buffer.concat([c.update(JSON.stringify(value)), c.final()]); return {iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64')}; };
  const open = (box) => { const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64')); d.setAuthTag(Buffer.from(box.tag, 'base64')); return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8')); };
  return {
    async list() { return (await load()).schedules; },
    async get(id) { return (await load()).schedules.find(s => s.id === id) || null; },
    create: (input, createdBy) => serial(async () => {
      const state = await load();
      if (state.schedules.length >= MAX_SCHEDULES) throw bad(`At most ${MAX_SCHEDULES} schedules`);
      const s = {id: randomUUID(), ...input, createdBy: String(createdBy || ''), createdAt: new Date(clock()).toISOString(), lastRun: null};
      s.nextRunAt = s.enabled ? new Date(nextOccurrence(s, clock())).toISOString() : null;
      await save({...state, schedules: [...state.schedules, s]});
      return s;
    }),
    update: (id, patch) => serial(async () => {
      const state = await load(), s = state.schedules.find(x => x.id === id);
      if (!s) return null;
      Object.assign(s, patch);
      if ('days' in patch || 'time' in patch || 'timeZone' in patch || 'enabled' in patch) s.nextRunAt = s.enabled ? new Date(nextOccurrence(s, clock())).toISOString() : null;
      await save(state);
      return s;
    }),
    remove: (id) => serial(async () => { const state = await load(); if (!state.schedules.some(s => s.id === id)) return false; await save({...state, schedules: state.schedules.filter(s => s.id !== id)}); return true; }),
    async token() { const t = (await load()).token; if (!t) return null; try { return open(t); } catch { return null; } },
    setToken: (value) => serial(async () => { const state = await load(); await save({...state, token: value ? seal(value) : null}); }),
  };
}

// --- Runner -------------------------------------------------------------------------------

export function createUpdateScheduler({store, controlUrl, clientFactory, getHostsClient, clock = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), log = m => console.log(m), prepare = prepareOsUpdateReview}) {
  let busy = null, timer = null;

  async function session() {
    const t = await store.token();
    if (!t?.token) throw bad('No API token is saved for scheduled updates.');
    return {control: clientFactory(controlUrl, {authorization: `Bearer ${t.token}`}), user: {username: 'scheduler', role: 'operator'}};
  }
  const notify = (s, severity, title, message) => s.control.request('/api/notifications', {method: 'POST', body: JSON.stringify({severity, title, message})}).catch(() => {});

  // One scheduled update from start to end. Records how it went on the schedule.
  async function execute(schedule, {manual = false} = {}) {
    const record = (lastRun) => store.update(schedule.id, {lastRun: {...lastRun, manual}});
    const started = new Date(clock()).toISOString(), title = `Scheduled updates: ${schedule.name}`;
    let s, windowId = null;
    await record({status: 'running', startedAt: started, message: 'Scanning hosts…'});
    try {
      s = await session();
      const c = getHostsClient();
      if (!c) throw bad('Anvilonix Hosts is not configured for the Dashboard.');
      await c.request('/api/scan', {method: 'POST', body: JSON.stringify({connection: schedule.serverId, user: 'scheduler'}), timeoutMs: 330000});
      await record({status: 'running', startedAt: started, message: 'Reviewing…'});
      const review = await prepare(s, schedule.serverId, c);
      if (!review.ready) {
        const message = `Not started: ${review.problems.join(' ')}`;
        await record({status: 'skipped', startedAt: started, endedAt: new Date(clock()).toISOString(), message});
        await notify(s, 'warning', title, message);
        return;
      }
      const needs = review.members.filter(m => (m.pending || 0) > 0 || m.rebootRequired);
      if (!needs.length) {
        await record({status: 'nothing-to-do', startedAt: started, endedAt: new Date(clock()).toISOString(), message: 'Every host was up to date.'});
        return;
      }
      const minutes = Math.min(7 * 24 * 60, review.members.length * 60 + 30);
      try {
        const w = await s.control.request('/api/maintenance', {method: 'POST', body: JSON.stringify({scope: {kind: 'server', serverId: schedule.serverId}, durationMinutes: minutes, reason: title})});
        windowId = w?.id || null;
      } catch (e) { log(JSON.stringify({warning: 'scheduled-update-maintenance', schedule: schedule.id, error: e.upstreamMessage || e.message})); }
      const run = await c.request('/api/runs/os-update', {method: 'POST', body: JSON.stringify({connection: schedule.serverId, revision: review.revision, skip: review.skip, user: 'scheduler'})});
      const names = review.members.map(m => m.member);
      await record({status: 'running', startedAt: started, runId: run?.id || null, message: `Updating ${names.join(', ')}…`});
      let current = run;
      const deadline = clock() + (minutes + 30) * 60000;
      while (current?.status === 'running' && clock() < deadline) {
        await sleep(POLL_MS);
        current = (await c.request(`/api/runs/${run.id}`).catch(() => ({run: current}))).run || current;
      }
      const ok = current?.status === 'succeeded';
      const message = ok
        ? `Updated ${names.join(', ')}${review.skip.length ? `; skipped ${review.skip.join(', ')}, which runs Anvilonix Hosts` : ''}.`
        : `The update ${current?.status === 'running' ? 'did not finish in time' : `ended ${current?.status || 'with an unknown result'}`}. Check the run in Host access; a host that failed stays evacuated.`;
      await record({status: ok ? 'succeeded' : 'failed', startedAt: started, endedAt: new Date(clock()).toISOString(), runId: run?.id || null, message});
      await notify(s, ok ? 'info' : 'critical', title, message);
    } catch (e) {
      const message = `Failed: ${e.expose ? e.message : e.upstreamMessage || e.message || 'unknown error'}`;
      await record({status: 'failed', startedAt: started, endedAt: new Date(clock()).toISOString(), message});
      if (s) await notify(s, 'critical', title, message);
    } finally {
      if (windowId && s) await s.control.request(`/api/maintenance/${windowId}/end`, {method: 'POST', body: '{}'}).catch(() => {});
    }
  }

  // Due schedules, one at a time. A run more than an hour late is recorded as missed.
  async function tick() {
    if (busy) return;
    const now = clock();
    for (const s of await store.list()) {
      if (!s.enabled || !s.nextRunAt || Date.parse(s.nextRunAt) > now) continue;
      const late = now - Date.parse(s.nextRunAt) > MISSED_AFTER;
      await store.update(s.id, {nextRunAt: new Date(nextOccurrence(s, now)).toISOString(), ...(late ? {lastRun: {status: 'missed', startedAt: null, endedAt: new Date(now).toISOString(), message: `Missed ${s.nextRunAt}: the Dashboard was not running.`}} : {})});
      if (late) continue;
      busy = execute(s).finally(() => { busy = null; });
      return busy;
    }
  }

  return {
    tick,
    runNow(schedule) {
      if (busy) throw bad('A scheduled update is running. Wait for it to finish.', 409);
      busy = execute(schedule, {manual: true}).finally(() => { busy = null; });
      return busy;
    },
    running: () => !!busy,
    start() { timer = setInterval(() => { tick().catch(e => log(JSON.stringify({warning: 'scheduled-update', error: e.message}))); }, 60000); timer.unref?.(); },
    stop() { clearInterval(timer); },
  };
}
