// Service incidents: when a checked service went down and when it recovered, from the
// service monitor's alerts. Kept for 90 days (at most 500), saved to a JSON file on each
// change so a restart keeps them. An incident still open when Monitoring restarts stays
// open until the service recovers.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const KEEP_MS = 90 * 86400000, MAX = 500;

export function createIncidents({ file = null, clock = Date.now, log = console.warn } = {}) {
  let list = [], chain = Promise.resolve();
  const valid = (i) => i && typeof i.name === 'string' && typeof i.start === 'string' && (i.end === null || typeof i.end === 'string');
  function prune() {
    const cutoff = clock() - KEEP_MS;
    list = list.filter((i) => i.end === null || Date.parse(i.end) >= cutoff).slice(-MAX);
  }
  async function load() {
    if (!file) return;
    try { const raw = JSON.parse(await readFile(file, 'utf8')); list = Array.isArray(raw.incidents) ? raw.incidents.filter(valid) : []; prune(); }
    catch (e) { if (e.code !== 'ENOENT') log(JSON.stringify({ warning: 'incidents-unreadable', error: e.message })); }
  }
  function save() {
    if (!file) return chain;
    const body = JSON.stringify({ schemaVersion: 1, incidents: list });
    chain = chain.then(async () => {
      try { await mkdir(dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; await writeFile(tmp, body, { mode: 0o600 }); await rename(tmp, file); }
      catch (e) { log(JSON.stringify({ warning: 'incidents-save-failed', error: e.message })); }
    });
    return chain;
  }
  // A service-monitor alert: {event: 'down' | 'recovered', name, since, at, error}.
  function observe(alert) {
    if (alert.event === 'down') {
      if (!list.some((i) => i.name === alert.name && i.end === null)) list.push({ name: alert.name, start: alert.since || alert.at, end: null, error: String(alert.error || '').slice(0, 200), ...(alert.maintenance ? { maintenance: true } : {}) });
    } else if (alert.event === 'recovered') {
      const open = [...list].reverse().find((i) => i.name === alert.name && i.end === null);
      if (open) open.end = alert.at;
      else list.push({ name: alert.name, start: alert.since || alert.at, end: alert.at, error: '' });
    } else return save();
    prune();
    return save();
  }
  // Newest first, within the last `days`.
  const recent = (days = 30) => { const cutoff = clock() - days * 86400000; return list.filter((i) => i.end === null || Date.parse(i.end) >= cutoff).slice().reverse(); };
  return { load, observe, recent, save };
}
