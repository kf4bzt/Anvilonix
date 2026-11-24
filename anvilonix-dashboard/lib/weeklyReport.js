// The weekly lab report: one short message to the Notifications destination summarising the
// last 7 days: service uptime and incidents, alerts, capacity forecasts, right-sizing
// suggestions, backups, and scheduled updates. buildReport is pure; createWeeklyReport keeps
// the schedule (a weekday and time in a time zone) and sends it through Incus Control.
import {readFile, writeFile, rename, mkdir} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {nextOccurrence, validTimeZone} from './updateSchedules.js';

const WEEK = 7 * 86400000, MAX_CHARS = 1000;
const bad = (message, statusCode = 400) => Object.assign(new Error(message), {statusCode, expose: true});
const pct = (v) => `${v >= 100 ? 100 : v.toFixed(v >= 99.9 ? 2 : 1)}%`;
function duration(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} d ${Math.floor((m % 1440) / 60)} h`;
}
const join2 = (items, more) => items.join(', ') + (more > 0 ? ` and ${more} more` : '');

// {labName, now, services, insights, alerts, backups, schedules} -> {title, message, severity}.
// A missing source (null) is said to be unavailable, never reported as fine.
export function buildReport({labName = '', now = Date.now(), services = null, insights = null, alerts = null, backups = null, schedules = []}) {
  const since = now - WEEK, lines = [];
  let concern = false;

  // Services: uptime over 7 days, worst first, with outages outside maintenance.
  if (services && services.services.length) {
    const incidents = services.incidents.filter((i) => !i.maintenance && Date.parse(i.end || new Date(now).toISOString()) >= since);
    const rows = services.services.map((s) => {
      const own = incidents.filter((i) => i.name === s.name);
      const down = own.reduce((t, i) => t + (Date.parse(i.end || new Date(now).toISOString()) - Math.max(Date.parse(i.start), since)), 0);
      return {name: s.name, up: s.uptime['7d'], incidents: own.length, down};
    }).sort((a, b) => (a.up ?? 101) - (b.up ?? 101));
    const notPerfect = rows.filter((r) => r.up !== null && r.up < 100);
    if (notPerfect.some((r) => r.up < 99)) concern = true;
    lines.push(notPerfect.length
      ? `Uptime (7 days): ${join2(notPerfect.slice(0, 3).map((r) => `${r.name} ${pct(r.up)}${r.incidents ? ` (${r.incidents} outage${r.incidents === 1 ? '' : 's'}, ${duration(r.down)} down)` : ''}`), notPerfect.length - 3)}${rows.length > notPerfect.length ? `; ${rows.length - notPerfect.length} other${rows.length - notPerfect.length === 1 ? '' : 's'} 100%` : ''}.`
      : `Uptime (7 days): all ${rows.length} service${rows.length === 1 ? '' : 's'} 100%.`);
  } else if (services === null) lines.push('Uptime: Monitoring was not reachable.');

  // Certificates: those close to expiry (by Monitoring's alert rule), or the next one due.
  const certs = services?.certificates || [];
  if (certs.length) {
    const due = (c) => (c.daysLeft <= 0 ? 'expired' : c.daysLeft < 1 ? 'expires within a day' : `expires in ${Math.floor(c.daysLeft)} day${Math.floor(c.daysLeft) === 1 ? '' : 's'}`);
    const soon = certs.filter((c) => ['warning', 'critical'].includes(c.level) && c.daysLeft !== null).sort((a, b) => a.daysLeft - b.daysLeft);
    const unreadable = certs.filter((c) => c.level === 'error');
    const valid = certs.filter((c) => c.level === 'ok' && c.daysLeft !== null).sort((a, b) => a.daysLeft - b.daysLeft);
    if (soon.length) concern = true;
    const head = soon.length
      ? `Certificates: ${join2(soon.slice(0, 3).map((c) => `${c.name} ${due(c)}`), soon.length - 3)}`
      : valid.length ? `Certificates: all ${valid.length} valid; next ${valid[0].name} in ${Math.floor(valid[0].daysLeft)} days` : 'Certificates: not checked yet';
    lines.push(`${head}${unreadable.length ? `; ${unreadable.length} could not be read` : ''}.`);
  }

  // Alerts raised this week, and what is still active.
  if (alerts) {
    const raised = (alerts.history || []).filter((h) => h.state !== 'resolved' && Date.parse(h.at || h.firstSeen || 0) >= since);
    const critical = raised.filter((h) => h.severity === 'critical').length;
    const activeCritical = (alerts.active || []).filter((a) => a.severity === 'critical' && !a.maintenance).length;
    if (activeCritical) concern = true;
    lines.push(raised.length || alerts.active?.length
      ? `Alerts: ${raised.length} raised${critical ? ` (${critical} critical)` : ''}; ${alerts.active?.length || 0} active now${activeCritical ? `, ${activeCritical} critical` : ''}.`
      : 'Alerts: none this week.');
  } else lines.push('Alerts: Incus Control was not reachable.');

  // Capacity forecasts within 30 days, and right-sizing suggestions.
  if (insights) {
    const soon = insights.forecasts.filter((f) => f.daysToFull !== null && f.daysToFull <= 30);
    if (soon.some((f) => f.daysToFull <= 7)) concern = true;
    lines.push(soon.length
      ? `Capacity: ${join2(soon.slice(0, 3).map((f) => `${f.kind === 'pool' ? `pool ${f.name}` : `${f.name} disk`} full in ${f.daysToFull < 1 ? 'under a day' : `~${Math.round(f.daysToFull)} days`}`), soon.length - 3)}.`
      : 'Capacity: nothing forecast to fill within 30 days.');
    if (insights.rightsizing.length) {
      const r = insights.rightsizing;
      lines.push(`Right-sizing: ${r.length} suggestion${r.length === 1 ? '' : 's'} (${join2(r.slice(0, 2).map((x) => `${x.name} ${x.resource} ${x.current || '?'}→${x.suggested}`), r.length - 2)}).`);
    }
  }

  // Backups: instances with no stored backup, and failed runs this week.
  if (backups) {
    const coverage = (backups.coverage || []).filter((c) => c.coverage !== 'unmapped');
    const missing = coverage.filter((c) => c.coverage !== 'stored');
    const failed = (backups.runs || []).filter((r) => r.status === 'failed' && Date.parse(r.finishedAt || r.startedAt || 0) >= since);
    if (missing.length || failed.length) concern = true;
    // Scheduled S3 backups close to (or over) their transfer limit.
    const near = (backups.sizeTrends || []).filter((t) => t.overLimitAt || t.percent >= 80 || (t.daysToLimit !== null && t.daysToLimit <= 14));
    if (near.length) concern = true;
    lines.push(coverage.length
      ? `Backups: ${coverage.length - missing.length} of ${coverage.length} instances have one${missing.length ? `; none for ${join2(missing.slice(0, 3).map((c) => c.instance), missing.length - 3)}` : ''}${failed.length ? `; ${failed.length} run${failed.length === 1 ? '' : 's'} failed this week` : ''}.`
      : 'Backups: no instances are mapped to Backups.');
    if (near.length) lines.push(`Backup sizes: ${near.slice(0, 3).map((t) => (t.overLimitAt ? `${t.instance} went over its ${t.limitGiB} GiB limit` : `${t.instance} at ${t.percent}% of its ${t.limitGiB} GiB limit${t.daysToLimit !== null ? `, full in about ${Math.floor(t.daysToLimit)} days` : ''}`)).join('; ')}${near.length > 3 ? `; and ${near.length - 3} more` : ''}. Raise the limit under Protection → Edit schedule.`);
  }

  // Scheduled updates that ran this week.
  const ran = schedules.filter((s) => s.lastRun && Date.parse(s.lastRun.endedAt || s.lastRun.startedAt || 0) >= since);
  if (ran.length) {
    const label = {succeeded: 'updated', 'nothing-to-do': 'up to date', skipped: 'skipped', failed: 'failed', missed: 'missed', running: 'running'};
    if (ran.some((s) => ['failed', 'skipped', 'missed'].includes(s.lastRun.status))) concern = true;
    lines.push(`Updates: ${ran.map((s) => `${s.name} ${label[s.lastRun.status] || s.lastRun.status}`).join(', ')}.`);
  }

  const title = `Weekly lab report${labName ? `: ${labName}` : ''}`;
  let message = lines.join('\n');
  if (message.length > MAX_CHARS) message = `${message.slice(0, MAX_CHARS - 1)}…`;
  return {title, message: message || 'Nothing to report.', severity: concern ? 'warning' : 'info'};
}

// Why Incus Control did not pass the report on, in words for the panel.
export function failureReason(e) {
  if (e?.status === 401 || e?.status === 403) return 'Incus Control refused the saved API token (revoked, expired or not operator). Save a new one under Host access → Scheduled updates';
  if (e?.status === 404) return 'Update Incus Control to 0.2.0-alpha.70 or later to send reports';
  if (e?.upstreamMessage) return `Incus Control: ${e.upstreamMessage}`;
  if (e?.status) return `Incus Control answered HTTP ${e.status}`;
  return `Incus Control was not reachable (${String(e?.message || 'no detail').slice(0, 200)})`;
}

export function reportSettingsInput(body) {
  const day = body?.day, time = body?.time, timeZone = body?.timeZone, enabled = body?.enabled;
  if (!Number.isInteger(day) || day < 0 || day > 6) throw bad('Choose a day');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time || '')) throw bad('Time: HH:MM, 24-hour');
  if (!validTimeZone(timeZone)) throw bad('Unknown time zone');
  if (typeof enabled !== 'boolean') throw bad('enabled must be true or false');
  return {day, time, timeZone, enabled};
}

export function createWeeklyReport({dataDir, gather, send, clock = Date.now, log = (m) => console.log(m)}) {
  const file = join(dataDir, 'weekly-report.json');
  let cache = null, timer = null, busy = false;
  async function load() {
    if (cache) return cache;
    try { cache = JSON.parse(await readFile(file, 'utf8')); } catch { cache = {enabled: false, day: 1, time: '08:00', timeZone: 'UTC', nextRunAt: null, lastSent: null}; }
    return cache;
  }
  async function save(next) {
    await mkdir(dirname(file), {recursive: true});
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', {mode: 0o600});
    await rename(tmp, file);
    cache = next;
  }
  const next = (s, after) => (s.enabled ? new Date(nextOccurrence({days: [s.day], time: s.time, timeZone: s.timeZone}, after)).toISOString() : null);

  // Every attempt is recorded, a failed delivery included, with the reason shown in the panel.
  async function sendNow() {
    const report = buildReport({...await gather(), now: clock()});
    let result;
    try { result = await send(report); } catch (e) { result = {delivered: false, reason: failureReason(e)}; }
    const s = await load();
    await save({...s, lastSent: {at: new Date(clock()).toISOString(), delivered: result?.delivered === true, reason: result?.reason || null, severity: report.severity}});
    return {...report, delivered: result?.delivered === true, reason: result?.reason || null};
  }
  return {
    load,
    async update(input) { const s = await load(); const n = {...s, ...input}; n.nextRunAt = next(n, clock()); await save(n); return n; },
    async preview() { return buildReport({...await gather(), now: clock()}); },
    sendNow,
    // Sends when due; a report more than six hours late is skipped to the next week.
    async tick() {
      if (busy) return;
      const s = await load(), now = clock();
      if (!s.enabled || !s.nextRunAt || Date.parse(s.nextRunAt) > now) return;
      busy = true;
      try {
        const late = now - Date.parse(s.nextRunAt) > 6 * 3600000;
        await save({...s, nextRunAt: next(s, now)});
        if (!late) await sendNow();
      } catch (e) { log(JSON.stringify({warning: 'weekly-report', error: e.message})); }
      finally { busy = false; }
    },
    start() { timer = setInterval(() => { void this.tick(); }, 60000); timer.unref?.(); },
    stop() { clearInterval(timer); },
  };
}
