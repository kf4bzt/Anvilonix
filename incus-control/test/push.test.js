import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createECDH, createDecipheriv, hkdfSync, randomBytes, createPublicKey, verify } from 'node:crypto';
import { checkEndpoint, encryptPayload, generateVapidKeys, vapidAuthorization, sendPush } from '../lib/webPush.js';
import { createPushStore } from '../lib/pushStore.js';
import { createPushDelivery, pushPayload } from '../lib/pushDelivery.js';
import { pushRoutes, endpointHash } from '../routes/push.js';
import { createAlertStore } from '../lib/alertStore.js';
import { createAlertEvaluator } from '../lib/alertEvaluator.js';
import { monitoringAlertRoutes } from '../routes/monitoringAlerts.js';

// A browser: its key pair and auth secret, and RFC 8291 decryption.
function browser() {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys(); const auth = randomBytes(16);
  const keys = { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') };
  const decrypt = (body) => {
    const salt = body.subarray(0, 16), idlen = body[20], asPublic = body.subarray(21, 21 + idlen), sealed = body.subarray(21 + idlen);
    const h = (s, k, info, n) => Buffer.from(hkdfSync('sha256', k, s, info, n));
    const ikm = h(auth, ecdh.computeSecret(asPublic), Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), asPublic]), 32);
    const d = createDecipheriv('aes-128-gcm', h(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), h(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
    d.setAuthTag(sealed.subarray(-16));
    const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
    assert.equal(plain[plain.length - 1], 2, 'last-record delimiter');
    return JSON.parse(plain.subarray(0, -1).toString());
  };
  return { keys, decrypt };
}
const FCM = 'https://fcm.googleapis.com/fcm/send/abc123';
const tmp = async () => join(await mkdtemp(join(tmpdir(), 'push-')), 'push.json');

test('only the browsers\' push services are accepted as endpoints', () => {
  for (const ok of [FCM, 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/abc', 'https://wns2-par02p.notify.windows.com/w/?token=x']) assert.equal(checkEndpoint(ok), null, ok);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://user:pw@fcm.googleapis.com/x', 'https://evilfcm.googleapis.com.attacker.net/x', 'https://192.168.1.10/x', 'https://notfcm.googleapis.co/x', 'nonsense']) assert.ok(checkEndpoint(bad), bad);
});

test('messages decrypt with the browser\'s keys, and the VAPID token verifies for the push service', () => {
  const b = browser(), body = encryptPayload(b.keys, JSON.stringify({ title: 'Service down: Gitea ✓' }));
  assert.equal(body.readUInt32BE(16), 4096);
  assert.deepEqual(b.decrypt(body), { title: 'Service down: Gitea ✓' });
  assert.throws(() => encryptPayload({ p256dh: 'AAAA', auth: b.keys.auth }, 'x'), /Invalid subscription keys/);
  const v = generateVapidKeys(), header = vapidAuthorization(FCM, v, 'https://dashboard.lab', Date.UTC(2026, 10, 24));
  const [, jwt, k] = header.match(/^vapid t=([^,]+), k=(.+)$/), [h, c, sig] = jwt.split('.'), pub = Buffer.from(k, 'base64url');
  assert.equal(k, v.publicKey); assert.equal(pub.length, 65);
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.deepEqual(JSON.parse(Buffer.from(c, 'base64url')), { aud: 'https://fcm.googleapis.com', exp: Date.UTC(2026, 10, 24) / 1000 + 43200, sub: 'https://dashboard.lab' });
});

test('sending: headers, a dropped subscription is gone, other failures are said', async () => {
  const b = browser(), vapid = generateVapidKeys(), seen = [];
  let status = 201;
  const fetcher = async (url, opts) => { seen.push({ url, opts }); if (status === 0) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); return new Response(null, { status }); };
  assert.deepEqual(await sendPush({ endpoint: FCM, keys: b.keys }, { title: 'x' }, { vapid, subject: 'https://d.lab', urgency: 'high', fetcher }), { ok: true, status: 201 });
  const { headers, redirect } = seen[0].opts;
  assert.deepEqual([headers['content-encoding'], headers.ttl, headers.urgency, redirect], ['aes128gcm', '86400', 'high', 'error']);
  assert.match(headers.authorization, /^vapid t=.+, k=/);
  assert.deepEqual(b.decrypt(Buffer.from(seen[0].opts.body)), { title: 'x' });
  status = 410; assert.deepEqual(await sendPush({ endpoint: FCM, keys: b.keys }, {}, { vapid, fetcher }), { ok: false, gone: true, status: 410, error: 'Push service answered HTTP 410' });
  status = 500; assert.equal((await sendPush({ endpoint: FCM, keys: b.keys }, {}, { vapid, fetcher })).gone, false);
  status = 0; assert.match((await sendPush({ endpoint: FCM, keys: b.keys }, {}, { vapid, fetcher })).error, /not reachable \(ENOTFOUND\)/);
  const before = seen.length;
  assert.equal((await sendPush({ endpoint: 'https://192.168.1.5/x', keys: b.keys }, {}, { vapid, fetcher })).gone, true);
  assert.equal(seen.length, before, 'never posted to a host outside the push services');
});

test('the store: owner-only file, one entry per endpoint, limits, own devices only, dropped ones removed', async () => {
  const path = await tmp(), store = createPushStore(path), b = browser();
  const v = await store.vapid(); assert.deepEqual(await store.vapid(), v, 'made once');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const d = await store.save({ username: 'alice', endpoint: FCM, keys: b.keys, label: 'Pixel', minSeverity: 'warning', subject: 'https://dash.lab' });
  const again = await store.save({ username: 'alice', endpoint: FCM, keys: b.keys, label: 'Pixel 9', minSeverity: 'critical' });
  assert.equal(again.id, d.id); assert.equal((await store.list()).length, 1); assert.equal(await store.subject(), 'https://dash.lab');
  await assert.rejects(store.save({ username: 'alice', endpoint: `${FCM}x`, keys: b.keys, label: '', minSeverity: 'info' }), /Name this device/);
  for (let i = 1; i < 10; i++) await store.save({ username: 'alice', endpoint: `${FCM}${i}`, keys: b.keys, label: `D${i}`, minSeverity: 'info' });
  await assert.rejects(store.save({ username: 'alice', endpoint: `${FCM}99`, keys: b.keys, label: 'One more', minSeverity: 'info' }), /At most 10 devices per person/);
  assert.equal(await store.remove(d.id, { username: 'bob' }), false);
  assert.equal(await store.remove(d.id, { username: 'alice' }), true);
  const [x, y] = await store.list();
  await store.recordResults([{ id: x.id, result: { ok: false, gone: true } }, { id: y.id, result: { ok: false, gone: false, error: 'Push service answered HTTP 500' } }]);
  const left = await store.list();
  assert.equal(left.some((r) => r.id === x.id), false);
  assert.equal(left.find((r) => r.id === y.id).lastError.message, 'Push service answered HTTP 500');
});

test('delivery: each device by its own minimum; a resolution reaches the same devices; failures recorded, never thrown', async () => {
  const store = createPushStore(await tmp()), b = browser(), got = [];
  await store.save({ username: 'alice', endpoint: `${FCM}1`, keys: b.keys, label: 'All', minSeverity: 'info' });
  await store.save({ username: 'alice', endpoint: `${FCM}2`, keys: b.keys, label: 'Critical', minSeverity: 'critical' });
  const fetcher = async (url, opts) => { got.push({ url, urgency: opts.headers.urgency, msg: b.decrypt(Buffer.from(opts.body)) }); return new Response(null, { status: url.endsWith('2') ? 500 : 201 }); };
  const push = createPushDelivery({ getStore: () => store, fetcher });
  assert.deepEqual(await push.send({ key: 'k1', severity: 'warning', state: 'firing', title: 'Pool 85% full', message: 'default' }), { sent: 1, failed: 0 });
  assert.deepEqual(got.map((g) => [g.url.slice(-1), g.urgency, g.msg.title, g.msg.tag]), [['1', 'high', 'Pool 85% full', 'k1']]);
  got.length = 0;
  assert.deepEqual(await push.send({ key: 'k2', severity: 'critical', state: 'resolved', title: 'Server unreachable', message: 'lab' }), { sent: 1, failed: 1 });
  assert.deepEqual(got.map((g) => [g.urgency, g.msg.title]).sort(), [['normal', 'Resolved: Server unreachable'], ['normal', 'Resolved: Server unreachable']]);
  assert.match((await store.list()).find((d) => d.label === 'Critical').lastError.message, /HTTP 500/);
  assert.ok((await store.list()).find((d) => d.label === 'All').lastSentAt);
  assert.equal(pushPayload({ title: 'x'.repeat(500), message: 'y'.repeat(900) }).body.length, 400);
});

function routes({ role = 'operator', username = 'alice', tokenId = null, store, fetcher }) {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.session = { role, username, tokenId }; next(); });
  app.use(pushRoutes({ getPushStore: () => store, getPushDelivery: () => createPushDelivery({ getStore: () => store, fetcher }) }));
  return app;
}

test('routes: people (operators and admins) manage their own devices; tokens, viewers and bad input are refused', async () => {
  const store = createPushStore(await tmp()), b = browser(), sent = [];
  const fetcher = async (url, opts) => { sent.push(b.decrypt(Buffer.from(opts.body))); return new Response(null, { status: 201 }); };
  const alice = routes({ store, fetcher }), bob = routes({ store, fetcher, username: 'bob', role: 'admin' });
  await request(routes({ store, role: 'viewer' })).get('/api/push').expect(403);
  await request(routes({ store, tokenId: 't1' })).get('/api/push').expect(403);
  const cfg = (await request(alice).get('/api/push').expect(200)).body;
  assert.equal(Buffer.from(cfg.publicKey, 'base64url').length, 65); assert.deepEqual(cfg.devices, []);
  const add = (app, body) => request(app).post('/api/push/devices').send({ endpoint: FCM, keys: b.keys, label: 'Pixel', minSeverity: 'warning', subject: 'https://dash.lab', ...body });
  await add(alice, { endpoint: 'https://192.168.1.10/push' }).expect(400);
  await add(alice, { keys: { p256dh: b.keys.p256dh, auth: 'short' } }).expect(400);
  await add(alice, { minSeverity: 'loud' }).expect(400);
  const dev = (await add(alice).expect(201)).body;
  assert.equal(dev.endpoint, undefined, 'the endpoint is never sent back');
  assert.deepEqual([dev.label, dev.minSeverity, dev.service, dev.endpointHash], ['Pixel', 'warning', 'fcm.googleapis.com', endpointHash(FCM)]);
  assert.equal((await request(bob).get('/api/push').expect(200)).body.devices.length, 0, 'only your own devices');
  await request(bob).post(`/api/push/devices/${dev.id}/test`).expect(404);
  await request(bob).delete(`/api/push/devices/${dev.id}`).expect(404);
  await request(alice).post(`/api/push/devices/${dev.id}/test`).expect(200);
  assert.deepEqual(sent.map((m) => [m.title, m.body]), [['Test notification', 'Anvilonix alerts reach Pixel.']]);
  await request(alice).delete(`/api/push/devices/${dev.id}`).expect(200);
  assert.deepEqual((await store.list()), []);
});

test('the evaluator pushes alerts without a webhook, and holds them in a maintenance window', async () => {
  const alertStore = createAlertStore(join(await mkdtemp(join(tmpdir(), 'pushev-')), 'a.json')), pushed = [];
  let suppressed = false;
  const ev = createAlertEvaluator({ listServers: async () => [{ id: 's', name: 'lab' }], gather: async () => ({ serverId: 's', serverName: 'lab', reachable: false }), alertStore, clock: () => 1000, post: async () => { throw new Error('no webhook: never called'); }, push: async (e) => { pushed.push([e.rule, e.state]); return { sent: 1 }; }, isSuppressed: async () => suppressed });
  await ev.tick();
  assert.deepEqual(pushed, [['server-unreachable', 'firing']]);
  suppressed = true;
  const held = createAlertEvaluator({ listServers: async () => [{ id: 't', name: 'other' }], gather: async () => ({ serverId: 't', serverName: 'other', reachable: false }), alertStore: createAlertStore(join(await mkdtemp(join(tmpdir(), 'pushev-')), 'a.json')), clock: () => 1000, push: async (e) => { pushed.push([e.rule, 'held?']); }, isSuppressed: async () => suppressed });
  await held.tick();
  assert.equal(pushed.length, 1);
});

test('Monitoring alerts reach push devices with or without a webhook; a webhook failure is still 502', async () => {
  const TOKEN = 'm'.repeat(40), pushed = [];
  const app = (webhook, sendAlert) => { const a = express(); a.use(express.json()); a.use(monitoringAlertRoutes({ getAlertStore: () => ({ getConfig: async () => ({ webhook }) }), sendAlert, pushAlert: async (e) => { pushed.push(e.title); return { sent: 1 }; }, token: TOKEN })); return a; };
  const post = (a) => request(a).post('/api/integrations/monitoring/v1/service-alerts').set('authorization', `Bearer ${TOKEN}`).send({ event: 'down', name: 'Gitea', url: '', error: 'HTTP 502', since: '' });
  assert.deepEqual((await post(app(null)).expect(200)).body, { delivered: true, pushed: 1, webhook: 'No alert webhook is configured' });
  assert.deepEqual((await post(app({ url: 'https://h', minSeverity: 'info' }, async () => {})).expect(200)).body, { delivered: true, pushed: 1 });
  await post(app({ url: 'https://h' }, async () => { throw Object.assign(new Error('webhook responded 500'), { expose: true }); })).expect(502);
  assert.deepEqual(pushed, ['Service down: Gitea', 'Service down: Gitea', 'Service down: Gitea']);
});
