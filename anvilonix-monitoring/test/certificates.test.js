import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCertificateChecks, certificateTargets, readCertificate, assess, createCertificateMonitor } from '../certificates.js';

const DAY = 86400000, NOW = Date.UTC(2026, 10, 23, 12);
const at = (days) => new Date(NOW + days * DAY).toISOString();

test('extra checks: host, host:port or objects; validated', () => {
  assert.deepEqual(parseCertificateChecks('["git.example.com", "nas.example.com:8443", {"name": "Router", "host": "192.168.1.1"}]'), [
    { name: 'git.example.com', host: 'git.example.com', port: 443 },
    { name: 'nas.example.com:8443', host: 'nas.example.com', port: 8443 },
    { name: 'Router', host: '192.168.1.1', port: 443 },
  ]);
  assert.deepEqual(parseCertificateChecks(''), []);
  for (const bad of ['[1]', '["a b"]', '["x.com:99999"]', '["https://x.com"]', JSON.stringify(Array(101).fill('a.com')), '[{"host":"x.com","name":""}]'])
    assert.throws(() => parseCertificateChecks(bad), undefined, bad);
});

test('targets: HTTPS service checks first, extras added once per host and port', () => {
  const t = certificateTargets([{ name: 'Gitea', url: 'https://git.example.com/api/healthz' }, { name: 'Plain', url: 'http://plain.example.com/' }, { name: 'Gitea API', url: 'https://git.example.com/other' }, { name: 'NAS', url: 'https://nas.example.com:8443/' }],
    [{ name: 'git.example.com', host: 'git.example.com', port: 443 }, { name: 'Wiki', host: 'wiki.example.com', port: 443 }]);
  assert.deepEqual(t.map((x) => `${x.name} ${x.host}:${x.port} ${x.source}`), ['Gitea git.example.com:443 service', 'NAS nas.example.com:8443 service', 'Wiki wiki.example.com:443 extra']);
});

// A fake TLS socket presenting a certificate.
function fakeConnect({ cert, authorized = true, authorizationError = null, error = null, hang = false }) {
  const seen = [];
  const connect = (opts) => {
    seen.push(opts);
    const s = new EventEmitter();
    Object.assign(s, { authorized, authorizationError, getPeerCertificate: () => cert, destroy() {}, setTimeout(ms, cb) { if (hang) setImmediate(cb); } });
    if (!hang) setImmediate(() => (error ? s.emit('error', error) : s.emit('secureConnect')));
    return s;
  };
  return { connect, seen };
}

test('reading a certificate: expiry, issuer, trust and name; failures are said', async () => {
  const cert = { valid_from: 'Oct 1 00:00:00 2026 GMT', valid_to: 'Dec 30 00:00:00 2026 GMT', subject: { CN: 'git.example.com' }, issuer: { O: "Let's Encrypt", CN: 'R11' }, subjectaltname: 'DNS:git.example.com' };
  const f = fakeConnect({ cert });
  const r = await readCertificate({ host: 'git.example.com', port: 443 }, { connect: f.connect });
  assert.deepEqual(r, { validFrom: '2026-10-01T00:00:00.000Z', validTo: '2026-12-30T00:00:00.000Z', subject: 'git.example.com', issuer: "Let's Encrypt", trusted: true, trustError: null, nameMatches: true });
  assert.equal(f.seen[0].servername, 'git.example.com');
  assert.equal(f.seen[0].rejectUnauthorized, false, 'an expired or untrusted certificate is still read');
  const wrong = await readCertificate({ host: 'other.example.com', port: 443 }, { connect: fakeConnect({ cert, authorized: false, authorizationError: 'SELF_SIGNED_CERT_IN_CHAIN' }).connect });
  assert.deepEqual([wrong.trusted, wrong.trustError, wrong.nameMatches], [false, 'SELF_SIGNED_CERT_IN_CHAIN', false]);
  assert.deepEqual(await readCertificate({ host: 'x.example.com', port: 443 }, { connect: fakeConnect({ error: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }).connect }), { error: 'Connection failed (ECONNREFUSED)' });
  assert.match((await readCertificate({ host: 'x.example.com', port: 443 }, { connect: fakeConnect({ hang: true }).connect, timeoutMs: 5000 })).error, /Timed out after 5s/);
});

test('levels: warning inside the rule\'s days, critical within 3 days or expired', () => {
  const rule = { enabled: true, thresholdDays: 14 };
  assert.deepEqual(assess({ validTo: at(30) }, rule, NOW), { daysLeft: 30, level: 'ok' });
  assert.deepEqual(assess({ validTo: at(10) }, rule, NOW), { daysLeft: 10, level: 'warning' });
  assert.deepEqual(assess({ validTo: at(2.5) }, rule, NOW), { daysLeft: 2.5, level: 'critical' });
  assert.deepEqual(assess({ validTo: at(-1) }, rule, NOW), { daysLeft: -1, level: 'critical' });
  assert.deepEqual(assess({ validTo: at(20) }, { enabled: true, thresholdDays: 21 }, NOW).level, 'warning');
  assert.deepEqual(assess({ error: 'x' }, rule, NOW), { daysLeft: null, level: 'error' });
});

test('alerts: once on warning, again on critical, resolved on renewal, and not repeated after a restart', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'certs-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'certificates.json'), rule = { enabled: true, thresholdDays: 14 };
  const targets = [{ name: 'Gitea', host: 'git.example.com', port: 443 }, { name: 'Wiki', host: 'wiki.example.com', port: 443 }];
  let now = NOW, expiry = { 'git.example.com': at(10), 'wiki.example.com': at(60) };
  const read = async (x) => ({ validTo: expiry[x.host], issuer: "Let's Encrypt", trusted: true, nameMatches: true });
  const m = createCertificateMonitor({ targets, read, file, clock: () => now });
  let events = await m.check(rule);
  assert.deepEqual(events.map((e) => [e.key, e.severity, e.state, e.title]), [['certificate:git.example.com:443', 'warning', 'firing', 'Certificate for Gitea expires in 10 days']]);
  assert.match(events[0].message, /issued by Let's Encrypt, valid until 2026-12-03/);
  assert.deepEqual(m.list().map((c) => [c.name, c.daysLeft, c.level, c.alerting]), [['Gitea', 10, 'warning', 'warning'], ['Wiki', 60, 'ok', null]]);
  assert.deepEqual(await m.check(rule), [], 'still warning: nothing new');
  // A restart keeps quiet about what it already sent.
  const again = createCertificateMonitor({ targets, read, file, clock: () => now });
  assert.deepEqual(await again.check(rule), []);
  assert.equal(again.active().length, 1);
  now = NOW + 8 * DAY;
  events = await again.check(rule);
  assert.deepEqual(events.map((e) => [e.severity, e.state, e.title]), [['critical', 'firing', 'Certificate for Gitea expires in 2 days']]);
  expiry['git.example.com'] = at(98);
  events = await again.check(rule);
  assert.deepEqual(events.map((e) => [e.severity, e.state, e.title]), [['critical', 'resolved', 'Certificate for Gitea renewed']]);
  assert.equal(again.active().length, 0);
});

test('an unreachable host keeps its alert; a switched-off rule alerts nothing; a removed host resolves', async () => {
  let fail = false;
  const targets = [{ name: 'Gitea', host: 'git.example.com', port: 443 }];
  const m = createCertificateMonitor({ targets, read: async () => (fail ? { error: 'Connection failed (ECONNREFUSED)' } : { validTo: at(5) }), clock: () => NOW });
  assert.equal((await m.check({ enabled: true, thresholdDays: 14 })).length, 1);
  fail = true;
  assert.deepEqual(await m.check({ enabled: true, thresholdDays: 14 }), []);
  assert.deepEqual([m.list()[0].level, m.list()[0].error, m.list()[0].alerting], ['error', 'Connection failed (ECONNREFUSED)', 'warning']);
  fail = false;
  assert.deepEqual(await m.check({ enabled: false, thresholdDays: 14 }), []);
  assert.equal(m.active().length, 0);
  assert.equal(m.list()[0].level, 'warning', 'still shown');
  const gone = createCertificateMonitor({ targets, read: async () => ({ validTo: at(5) }), clock: () => NOW });
  await gone.check({ enabled: true, thresholdDays: 14 });
  targets.length = 0;
  assert.deepEqual((await gone.check({ enabled: true, thresholdDays: 14 })).map((e) => [e.key, e.state]), [['certificate:git.example.com:443', 'resolved']]);
});

test('GET /api/certificates needs sign-in and returns the checker\'s view', async (t) => {
  const http = await import('node:http');
  const { createHandler } = await import('../server.js');
  const body = { generatedAt: 'x', checkedAt: null, nextCheckAt: null, certificates: [{ name: 'Gitea', daysLeft: 10, level: 'warning' }] };
  const server = http.createServer(createHandler({ getState: () => ({}), getCertificates: () => body, username: 'viewer', password: 'very-secret-password' }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/api/certificates`)).status, 401);
  const res = await fetch(`${base}/api/certificates`, { headers: { authorization: `Basic ${Buffer.from('viewer:very-secret-password').toString('base64')}` } });
  assert.deepEqual(await res.json(), body);
  const none = http.createServer(createHandler({ getState: () => ({}), username: 'viewer', password: 'very-secret-password' }));
  await new Promise((r) => none.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => none.close(r)));
  assert.equal((await fetch(`http://127.0.0.1:${none.address().port}/api/certificates`, { headers: { authorization: `Basic ${Buffer.from('viewer:very-secret-password').toString('base64')}` } })).status, 404);
});

test('without alerting (Control cannot take the alert) nothing is marked; a refused alert is sent again next time', async () => {
  const targets = [{ name: 'Gitea', host: 'git.example.com', port: 443 }], rule = { enabled: true, thresholdDays: 14 };
  const m = createCertificateMonitor({ targets, read: async () => ({ validTo: at(5) }), clock: () => NOW });
  assert.deepEqual(await m.check(rule, { alerting: false }), []);
  assert.deepEqual([m.list()[0].level, m.list()[0].alerting], ['warning', null]);
  const [e] = await m.check(rule);
  assert.equal(e.state, 'firing');
  await m.forget(e.key);
  assert.equal((await m.check(rule)).length, 1, 'sent again');
});
