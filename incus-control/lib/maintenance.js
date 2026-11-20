// Maintenance windows: planned work during which alerts are not sent for what the window
// covers, and Monitoring does not count failed checks against uptime. A window covers the
// whole lab, one server (a registered Incus connection), one instance on a server, or one
// Monitoring service check. Windows end by themselves; ended ones are kept 30 days.
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const bad = (message) => Object.assign(new Error(message), { statusCode: 400, expose: true });
const KINDS = ['all', 'server', 'instance', 'service'];
const MAX_WINDOWS = 200, MAX_HOURS = 7 * 24, KEEP_ENDED_MS = 30 * 86400000;
const text = (v, max) => (typeof v === 'string' && v.trim().length <= max && ![...v].some((c) => c.charCodeAt(0) < 32) ? v.trim() : null);

// Whether a window covers an alert ({serverId, subject, rule}).
export function covers(window, alert) {
  const s = window.scope;
  if (s.kind === 'all') return true;
  if (s.kind === 'service') return alert.rule === 'service-down' && alert.subject === s.name;
  if (!alert.serverId || alert.serverId !== s.serverId) return false;
  if (s.kind === 'server') return true;
  return alert.subject === s.name;
}

export function createMaintenanceStore(path, { clock = Date.now } = {}) {
  let chain = Promise.resolve();
  async function read() {
    try { const raw = JSON.parse(await readFile(path, 'utf8')); return Array.isArray(raw.windows) ? raw.windows : []; }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function write(windows) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ schemaVersion: 1, windows }, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, path);
  }
  const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
  const endOf = (w) => Date.parse(w.endedAt || w.endsAt);
  const isActive = (w, now) => Date.parse(w.startsAt) <= now && now < endOf(w);

  async function list() {
    const now = clock();
    return (await read()).filter((w) => now - endOf(w) < KEEP_ENDED_MS)
      .map((w) => ({ ...w, state: isActive(w, now) ? 'active' : Date.parse(w.startsAt) > now ? 'upcoming' : 'ended' }))
      .sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
  }

  return {
    list,
    async active(now = clock()) { return (await read()).filter((w) => isActive(w, now)); },
    // Windows active now or starting within `withinMs` (for Monitoring and the status page).
    async current(withinMs = 7 * 86400000, now = clock()) { return (await read()).filter((w) => endOf(w) > now && Date.parse(w.startsAt) <= now + withinMs); },
    async covering(alert, now = clock()) { return (await read()).find((w) => isActive(w, now) && covers(w, alert)) || null; },
    create: (input, createdBy) => serial(async () => {
      const kind = input?.scope?.kind;
      if (!KINDS.includes(kind)) throw bad('scope must be the whole lab, a server, an instance or a service');
      const scope = { kind };
      if (kind === 'server' || kind === 'instance') { scope.serverId = text(input.scope.serverId, 200); if (!scope.serverId) throw bad('choose a server'); }
      if (kind === 'instance' || kind === 'service') { scope.name = text(input.scope.name, 200); if (!scope.name) throw bad(kind === 'instance' ? 'choose an instance' : 'choose a service'); }
      const reason = text(input?.reason ?? '', 200);
      if (reason === null) throw bad('reason: up to 200 characters on one line');
      const now = clock(), start = input?.startsAt ? Date.parse(input.startsAt) : now;
      const end = input?.endsAt ? Date.parse(input.endsAt) : start + Number(input?.durationMinutes) * 60000;
      if (!Number.isFinite(start) || !Number.isFinite(end)) throw bad('give a start and an end, or a duration in minutes');
      if (start < now - 60000) throw bad('a window cannot start in the past');
      if (end <= start || end - start > MAX_HOURS * 3600000) throw bad(`a window lasts from 1 minute to ${MAX_HOURS / 24} days`);
      const windows = (await read()).filter((w) => now - endOf(w) < KEEP_ENDED_MS);
      if (windows.length >= MAX_WINDOWS) throw bad('too many maintenance windows; end or delete some first');
      const w = { id: randomUUID(), scope, reason, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString(), createdBy: String(createdBy || ''), createdAt: new Date(now).toISOString() };
      await write([...windows, w]);
      return w;
    }),
    // Ends an active window now, or removes one that has not started.
    finish: (id, by) => serial(async () => {
      const windows = await read(), w = windows.find((x) => x.id === id), now = clock();
      if (!w) return null;
      if (Date.parse(w.startsAt) > now) { await write(windows.filter((x) => x.id !== id)); return { ...w, state: 'deleted' }; }
      if (endOf(w) <= now) return { ...w, state: 'ended' };
      w.endedAt = new Date(now).toISOString(); w.endedBy = String(by || '');
      await write(windows);
      return { ...w, state: 'ended' };
    }),
  };
}
