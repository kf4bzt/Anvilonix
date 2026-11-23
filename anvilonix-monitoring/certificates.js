// Certificate expiry. Every HTTPS service check, and any extra host in CERTIFICATE_CHECKS, is
// connected to over TLS every 6 hours to read the certificate it presents: when it expires,
// who issued it, and whether it is trusted and matches the name. A certificate within the
// certificateExpiry rule's days (14 by default) raises a warning, within 3 days or expired a
// critical alert, and a renewed one resolves it. Alerts go through Incus Control; which
// certificates are alerting is saved, so a restart does not send them again.
import tls from 'node:tls';
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const DAY = 86400000;
export const CHECK_EVERY_MS = 6 * 3600000;
export const CRITICAL_DAYS = 3;

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;

// "host", "host:port" or {name, host, port}. At most 100.
export function parseCertificateChecks(raw) {
  if (!raw) return [];
  const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(list) || list.length > 100) throw new Error('Certificate checks must be an array of at most 100 entries');
  return list.map((entry) => {
    let host, port = 443, name;
    if (typeof entry === 'string') { const m = entry.trim().match(/^([^:\s]+)(?::(\d{1,5}))?$/); if (!m) throw new Error(`Certificate check "${entry}": use host or host:port`); host = m[1]; if (m[2]) port = Number(m[2]); }
    else if (entry && typeof entry === 'object') { host = entry.host; port = entry.port ?? 443; name = entry.name; }
    if (typeof host !== 'string' || !(HOST.test(host) || IPV4.test(host))) throw new Error(`Certificate check: "${host}" is not a host name`);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Certificate check ${host}: port must be 1 to 65535`);
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 80)) throw new Error(`Certificate check ${host}: name must be 1 to 80 characters`);
    return { name: name?.trim() || (port === 443 ? host : `${host}:${port}`), host: host.toLowerCase(), port };
  });
}

// The HTTPS service checks' hosts plus the extra list, one entry per host and port.
export function certificateTargets(serviceChecks, extra = []) {
  const seen = new Map();
  for (const c of serviceChecks) {
    let u; try { u = new URL(c.url); } catch { continue; }
    if (u.protocol !== 'https:') continue;
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase(), port = Number(u.port || 443), id = `${host}:${port}`;
    if (!seen.has(id)) seen.set(id, { name: c.name, host, port, source: 'service' });
  }
  for (const e of extra) { const id = `${e.host}:${e.port}`; if (!seen.has(id)) seen.set(id, { ...e, source: 'extra' }); }
  return [...seen.values()];
}

const field = (v) => (Array.isArray(v) ? v[0] : v) || null;

// Connects and reads the presented certificate; never sends anything but the TLS handshake.
export function readCertificate({ host, port }, { connect = tls.connect, timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (done) return; done = true; try { socket.destroy(); } catch {} resolve(r); };
    const socket = connect({ host, port, servername: IPV4.test(host) ? undefined : host, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] });
    socket.setTimeout?.(timeoutMs, () => finish({ error: `Timed out after ${timeoutMs / 1000}s` }));
    socket.once('error', (e) => finish({ error: `Connection failed (${String(e.code || e.message).slice(0, 120)})` }));
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      if (!cert || !cert.valid_to) return finish({ error: 'No certificate presented' });
      const mismatch = tls.checkServerIdentity(host, cert);
      finish({
        validFrom: new Date(cert.valid_from).toISOString(), validTo: new Date(cert.valid_to).toISOString(),
        subject: field(cert.subject?.CN), issuer: field(cert.issuer?.O) || field(cert.issuer?.CN),
        trusted: socket.authorized === true, trustError: socket.authorized ? null : String(socket.authorizationError || 'untrusted'),
        nameMatches: !mismatch,
      });
    });
  });
}

// {daysLeft, level}: level is ok, warning, critical or error (could not be read).
export function assess(result, rule, now) {
  if (result.error) return { daysLeft: null, level: 'error' };
  const daysLeft = (Date.parse(result.validTo) - now) / DAY;
  const level = daysLeft <= CRITICAL_DAYS ? 'critical' : daysLeft <= (rule?.thresholdDays ?? 14) ? 'warning' : 'ok';
  return { daysLeft: Math.round(daysLeft * 10) / 10, level };
}

export function certificateEvent(t, info, severity, state) {
  const days = info?.daysLeft;
  const when = days === null || days === undefined ? '' : days <= 0 ? 'has expired' : days < 1 ? 'expires within a day' : `expires in ${Math.floor(days)} day${Math.floor(days) === 1 ? '' : 's'}`;
  return { key: `certificate:${t.host}:${t.port}`, rule: 'certificate-expiry', subject: t.name, severity, state,
    title: state === 'resolved' ? `Certificate for ${t.name} renewed` : `Certificate for ${t.name} ${when}`,
    message: state === 'resolved'
      ? `${t.host}:${t.port} now presents a certificate valid until ${info?.validTo?.slice(0, 10) || 'unknown'}.`
      : `${t.host}:${t.port}, issued by ${info?.issuer || 'unknown'}, valid until ${info?.validTo?.slice(0, 10)}.${info?.trusted === false ? ` It is not trusted (${info.trustError}).` : ''} Check that automatic renewal is working.` };
}

// targets, the rule (from Control), send(events) for alerts; file keeps which are alerting.
export function createCertificateMonitor({ targets, read = readCertificate, file = null, clock = Date.now, log = console.warn }) {
  const results = new Map(); // id -> {..., checkedAt}
  let firing = new Map(), loaded = false, chain = Promise.resolve();
  const id = (t) => `${t.host}:${t.port}`;
  async function load() {
    if (loaded || !file) { loaded = true; return; }
    loaded = true;
    try { const raw = JSON.parse(await readFile(file, 'utf8')); if (raw && typeof raw.firing === 'object') firing = new Map(Object.entries(raw.firing).filter(([, v]) => ['warning', 'critical'].includes(v))); }
    catch (e) { if (e.code !== 'ENOENT') log(JSON.stringify({ warning: 'certificates-unreadable', error: e.message })); }
  }
  function save() {
    if (!file) return chain;
    const body = JSON.stringify({ schemaVersion: 1, firing: Object.fromEntries(firing) });
    chain = chain.then(async () => {
      try { await mkdir(dirname(file), { recursive: true }); const tmp = `${file}.${process.pid}.tmp`; await writeFile(tmp, body, { mode: 0o600 }); await rename(tmp, file); }
      catch (e) { log(JSON.stringify({ warning: 'certificates-save-failed', error: e.message })); }
    });
    return chain;
  }
  // Reads every certificate and returns the alert events (firing, escalated or resolved).
  // With alerting false (Control can't take these alerts yet), it only reads and shows.
  async function check(rule, { alerting = true } = {}) {
    await load();
    const now = clock(), events = [];
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (cursor < targets.length) { const t = targets[cursor++]; results.set(id(t), { ...await read(t), checkedAt: new Date(now).toISOString() }); }
    }));
    for (const t of targets) {
      const info = results.get(id(t)), { daysLeft, level } = assess(info, rule, now), was = firing.get(id(t));
      info.daysLeft = daysLeft; info.level = level;
      if (!alerting) continue;
      if (level === 'error') continue; // unreachable: the service check reports that; keep the alert state
      if (rule?.enabled === false) { firing.delete(id(t)); continue; } // switched off: shown, never alerted
      if (level === 'warning' || level === 'critical') {
        if (!was || (was === 'warning' && level === 'critical')) { firing.set(id(t), level); events.push(certificateEvent(t, info, level, 'firing')); }
      } else if (was) { firing.delete(id(t)); events.push(certificateEvent(t, info, was, 'resolved')); }
    }
    // A host no longer checked resolves its alert.
    if (alerting) for (const [key, was] of [...firing]) if (!targets.some((t) => id(t) === key)) { firing.delete(key); const [host, port] = [key.slice(0, key.lastIndexOf(':')), Number(key.slice(key.lastIndexOf(':') + 1))]; events.push(certificateEvent({ host, port, name: host }, null, was, 'resolved')); }
    await save();
    return events;
  }
  // Soonest expiry first; unreadable ones last.
  function list() {
    return targets.map((t) => {
      const r = results.get(id(t));
      return { name: t.name, host: t.host, port: t.port, source: t.source || 'extra', checkedAt: r?.checkedAt || null, validTo: r?.validTo || null, daysLeft: r?.daysLeft ?? null, level: r ? r.level : 'pending', issuer: r?.issuer || null, trusted: r?.trusted ?? null, nameMatches: r?.nameMatches ?? null, error: r?.error || null, alerting: firing.get(id(t)) || null };
    }).sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity));
  }
  // An alert Control did not accept is forgotten, so the next check sends it again.
  async function forget(key) { const k = key.replace(/^certificate:/, ''); if (firing.delete(k)) await save(); }
  const active = () => targets.filter((t) => firing.has(id(t))).map((t) => certificateEvent(t, results.get(id(t)), firing.get(id(t)), 'firing'));
  return { check, list, active, load, forget };
}
