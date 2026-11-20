import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { parseServiceChecks, checkService, createServiceMonitor } from '../serviceChecks.js';
import { ntfyTarget, formatAlert, createNotifier, createControlNotifier, createControlResourceNotifier } from '../notifier.js';

const rustfs = { name: 'RustFS', url: 'http://192.168.1.165:30292/health', expectJson: { status: 'ok' } };
const reply = (status, body) => async () => ({ status, ok: status >= 200 && status < 300, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const refused = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };

test('service check config is validated', () => {
  assert.deepEqual(parseServiceChecks(''), []);
  const [c] = parseServiceChecks(JSON.stringify([rustfs]));
  assert.equal(c.timeoutSeconds, 10);
  assert.deepEqual(c.expectJson, { status: 'ok' });
  assert.throws(() => parseServiceChecks('{}'), /array/);
  assert.throws(() => parseServiceChecks([{ url: rustfs.url }]), /name/);
  assert.throws(() => parseServiceChecks([rustfs, rustfs]), /Duplicate/);
  assert.throws(() => parseServiceChecks([{ name: 'x', url: 'http://u:p@host/' }]), /credentials/);
  assert.throws(() => parseServiceChecks([{ name: 'x', url: 'ftp://host/' }]), /HTTP/);
  assert.throws(() => parseServiceChecks([{ ...rustfs, expectJson: ['ok'] }]), /expectJson/);
  assert.throws(() => parseServiceChecks([{ ...rustfs, timeoutSeconds: 0 }]), /timeoutSeconds/);
});

test('a check passes on 2xx with the expected JSON fields, and explains each kind of failure', async () => {
  const [c] = parseServiceChecks([rustfs]);
  assert.equal((await checkService(c, { fetcher: reply(200, { status: 'ok', version: '1.0.0' }) })).ok, true);
  assert.match((await checkService(c, { fetcher: reply(200, { status: 'degraded' }) })).error, /Expected status="ok", got "degraded"/);
  assert.match((await checkService(c, { fetcher: reply(200, '<html>') })).error, /not JSON/);
  assert.match((await checkService(c, { fetcher: reply(503, {}) })).error, /HTTP 503/);
  assert.match((await checkService(c, { fetcher: reply(302, '') })).error, /HTTP 302/);
  assert.equal((await checkService(c, { fetcher: refused })).error, 'Connection failed (ECONNREFUSED)');
  const [plain] = parseServiceChecks([{ name: 'x', url: 'http://h/' }]);
  assert.equal((await checkService(plain, { fetcher: reply(204, '') })).ok, true);
});

test('down only after two failures in a row; one alert down, one on recovery, none while it stays down', async () => {
  let fetcher = refused, now = Date.parse('2026-11-05T07:00:00Z');
  const alerts = [];
  const m = createServiceMonitor({ checks: parseServiceChecks([rustfs]), notify: async (a) => { alerts.push(a); }, fetcher: (...a) => fetcher(...a), clock: () => now });
  const step = async () => { await m.tick(); now += 15000; return m.list()[0]; };

  assert.equal(m.list()[0].state, 'pending');
  assert.equal((await step()).state, 'failing'); // one blip: no alert
  assert.equal(alerts.length, 0);
  fetcher = reply(200, { status: 'ok' });
  assert.equal((await step()).state, 'up');
  assert.equal(alerts.length, 0); // never went down, so no "recovered"

  fetcher = refused;
  await step();
  const down = await step();
  assert.equal(down.state, 'down');
  assert.equal(down.downSince, '2026-11-05T07:00:30.000Z'); // the first failure of the streak
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].event, 'down');
  assert.match(alerts[0].error, /ECONNREFUSED/);
  await step(); await step();
  assert.equal(alerts.length, 1);

  fetcher = reply(200, { status: 'ok' });
  const up = await step();
  assert.equal(up.state, 'up');
  assert.equal(up.downSince, null);
  assert.equal(alerts.length, 2);
  assert.equal(alerts[1].event, 'recovered');
  assert.equal(alerts[1].since, '2026-11-05T07:00:30.000Z');
  assert.equal(up.firstFailureAt, undefined); // internal bookkeeping isn't exposed
});

test('a failing alert destination is logged and never stops the checks', async () => {
  const logs = [];
  const m = createServiceMonitor({ checks: parseServiceChecks([rustfs]), fetcher: refused, notify: async () => { throw new Error('ntfy unreachable'); }, log: (l) => logs.push(l) });
  await m.tick(); await m.tick();
  assert.equal(m.list()[0].state, 'down');
  assert.match(logs[0], /service-alert-failed/);
  assert.match(logs[0], /ntfy unreachable/);
});

test('ntfy topic URL splits into server root and topic; alerts are formatted per flavor', () => {
  assert.deepEqual(ntfyTarget('https://ntfy.sh/anvilonix-abc'), { postUrl: 'https://ntfy.sh/', topic: 'anvilonix-abc' });
  assert.deepEqual(ntfyTarget('https://lab/ntfy/alerts'), { postUrl: 'https://lab/ntfy/', topic: 'alerts' });
  assert.throws(() => ntfyTarget('https://ntfy.sh/'), /topic/);
  const down = { event: 'down', name: 'RustFS', url: rustfs.url, error: 'Connection failed (ECONNREFUSED)', since: '2026-11-05T07:00:30.000Z', at: '2026-11-05T07:00:45.000Z' };
  const n = formatAlert('ntfy', down, { topic: 't' });
  assert.equal(n.topic, 't'); assert.equal(n.priority, 4); assert.match(n.title, /RustFS down/); assert.match(n.message, /ECONNREFUSED/);
  assert.equal(formatAlert('ntfy', { ...down, event: 'recovered' }, { topic: 't' }).priority, 3);
  assert.equal(formatAlert('generic', down).service, 'RustFS');
});

test('the notifier is off without NOTIFY_URL and posts with the bearer token when set', async () => {
  assert.equal(createNotifier({}), null);
  assert.throws(() => createNotifier({ NOTIFY_URL: 'https://ntfy.sh/t', NOTIFY_FLAVOR: 'slack' }), /NOTIFY_FLAVOR/);
  const got = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(b) }); res.end('{}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const notify = createNotifier({ NOTIFY_URL: `http://127.0.0.1:${srv.address().port}/alerts`, NOTIFY_TOKEN: 'tk_x' });
    await notify({ event: 'down', name: 'RustFS', url: rustfs.url, error: 'x', since: 's', at: 'a' });
  } finally { srv.close(); }
  assert.equal(got[0].path, '/');
  assert.equal(got[0].auth, 'Bearer tk_x');
  assert.equal(got[0].body.topic, 'alerts');
});

test('without NOTIFY_URL, alerts go to Control with the monitoring token', async () => {
  const got = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(b) }); res.setHeader('content-type', 'application/json'); if (got.length === 2) { res.statusCode = 502; return res.end('{"error":"Delivery failed: webhook responded 403"}'); } if (got.length === 3) { res.statusCode = 404; return res.end('{}'); } res.end('{"delivered":true}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const notify = createControlNotifier(new URL(`http://127.0.0.1:${srv.address().port}`), 't'.repeat(40));
    assert.deepEqual(await notify({ event: 'down', name: 'RustFS', url: rustfs.url, error: null, since: 's', at: 'a' }), { delivered: true });
    assert.equal(got[0].path, '/api/integrations/monitoring/v1/service-alerts');
    assert.equal(got[0].auth, `Bearer ${'t'.repeat(40)}`);
    assert.deepEqual(got[0].body, { event: 'down', name: 'RustFS', url: rustfs.url, error: '', since: 's', at: 'a' });
    await assert.rejects(notify({ event: 'recovered', name: 'RustFS', at: 'b' }), /webhook responded 403/);
    await assert.rejects(notify({ event: 'recovered', name: 'RustFS', at: 'b' }), /update it/);
  } finally { srv.close(); }
});

test('resource alerts go to Control with only the fields it accepts', async () => {
  const got = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push({ path: req.url, body: JSON.parse(b) }); res.setHeader('content-type', 'application/json'); res.end('{"delivered":true}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const send = createControlResourceNotifier(new URL(`http://127.0.0.1:${srv.address().port}`), 't'.repeat(40));
    await send({ key: 'cpu:w', rule: 'instance-cpu-sustained', subject: 'web', severity: 'warning', state: 'firing', title: 'web: CPU high', message: 'm', ref: { secret: 'not sent' }, since: 'x' });
  } finally { srv.close(); }
  assert.equal(got[0].path, '/api/integrations/monitoring/v1/resource-alerts');
  assert.deepEqual(got[0].body, { key: 'cpu:w', rule: 'instance-cpu-sustained', subject: 'web', severity: 'warning', state: 'firing', title: 'web: CPU high', message: 'm' });
});
