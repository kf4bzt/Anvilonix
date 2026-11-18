import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../app.js';
import { createInventory } from '../lib/inventory.js';
import { createRuns } from '../lib/runs.js';
import { createScanner } from '../lib/scan.js';
import { fakeAnsible, rawScan } from './helpers.js';

const TOKEN = 't'.repeat(40);
const auth = { authorization: `Bearer ${TOKEN}` };
const scanned = [
  { type: 'ssh-ed25519', key: 'AAAA', fingerprint: 'SHA256:ed' },
  { type: 'ssh-rsa', key: 'BBBB', fingerprint: 'SHA256:rsa' },
];

async function setup(t, { now = 0 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'hosts-app-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inventory = createInventory(join(dir, 'inventory.json'));
  const runs = createRuns({ dir: join(dir, 'runs'), spawnFn: fakeAnsible(() => rawScan({ serverName: 'incus1' })).fn });
  const key = { publicKey: 'ssh-ed25519 PUB anvilonix-hosts', fingerprint: 'SHA256:runner', privateKeyPath: join(dir, 'k') };
  const scanner = createScanner({ inventory, runs, key, dataDir: dir });
  const clock = { now };
  const keyscans = [];
  const app = createApp({ token: TOKEN, key, inventory, scanner, runs, sourceAddress: '192.168.1.223', clock: () => clock.now, keyscanFn: async (a, p) => { keyscans.push([a, p]); return scanned; } });
  return { app, inventory, clock, keyscans };
}

test('refuses a short token at startup and any API call without the token', async (t) => {
  assert.throws(() => createApp({ token: 'short' }), /HOSTS_TOKEN/);
  const { app } = await setup(t);
  await request(app).get('/healthz').expect(200).expect((r) => assert.equal(r.body.app, 'anvilonix-hosts'));
  await request(app).get('/api/key').expect(401);
  await request(app).get('/api/key').set({ authorization: `Bearer ${'x'.repeat(40)}` }).expect(401);
});

test('the key endpoint returns only the public key and the setup script', async (t) => {
  const { app } = await setup(t);
  const r = await request(app).get('/api/key').set(auth).expect(200);
  assert.equal(r.body.publicKey, 'ssh-ed25519 PUB anvilonix-hosts');
  assert.match(r.body.setupScript, /from="192\.168\.1\.223"/);
  assert.equal(JSON.stringify(r.body).includes('privateKeyPath'), false);
});

test('adding a host: scan the key, then pin the confirmed fingerprint within ten minutes', async (t) => {
  const { app, inventory, clock, keyscans } = await setup(t);
  await request(app).post('/api/keyscan').set(auth).send({ address: '-oProxyCommand=x' }).expect(400);
  const scan = await request(app).post('/api/keyscan').set(auth).send({ address: '10.0.0.1', port: 22 }).expect(200);
  assert.deepEqual(keyscans, [['10.0.0.1', 22]]);
  assert.deepEqual(scan.body.keys, [{ type: 'ssh-ed25519', fingerprint: 'SHA256:ed' }, { type: 'ssh-rsa', fingerprint: 'SHA256:rsa' }]);
  await request(app).put('/api/hosts/srv-a/incus1').set(auth).send({ reviewId: scan.body.reviewId, fingerprint: 'SHA256:other' }).expect(400);
  const pinned = await request(app).put('/api/hosts/srv-a/incus1').set(auth).send({ reviewId: scan.body.reviewId, fingerprint: 'SHA256:ed', user: 'alice' }).expect(200);
  assert.deepEqual(pinned.body.hostKey, { type: 'ssh-ed25519', fingerprint: 'SHA256:ed' });
  assert.equal(pinned.body.pinnedBy, 'alice');
  assert.equal((await inventory.get('srv-a', 'incus1')).hostKey.key, 'AAAA');
  // A review is single-use and expires.
  await request(app).put('/api/hosts/srv-a/incus1').set(auth).send({ reviewId: scan.body.reviewId, fingerprint: 'SHA256:ed' }).expect(409);
  const late = await request(app).post('/api/keyscan').set(auth).send({ address: '10.0.0.2' }).expect(200);
  clock.now += 10 * 60 * 1000;
  await request(app).put('/api/hosts/srv-a/incus2').set(auth).send({ reviewId: late.body.reviewId, fingerprint: 'SHA256:ed' }).expect(409);
  await request(app).put('/api/hosts/srv-a/bad name').set(auth).send({}).expect(400);
});

test('hosts list hides key material; scan and remove work through the API', async (t) => {
  const { app } = await setup(t);
  const scan = await request(app).post('/api/keyscan').set(auth).send({ address: '10.0.0.1' }).expect(200);
  await request(app).put('/api/hosts/srv-a/incus1').set(auth).send({ reviewId: scan.body.reviewId, fingerprint: 'SHA256:ed' }).expect(200);
  const result = await request(app).post('/api/scan').set(auth).send({ connection: 'srv-a', user: 'alice' }).expect(200);
  assert.equal(result.body.run.status, 'success');
  assert.equal(result.body.results['srv-a'].incus1.packages.pending, 3);
  const list = await request(app).get('/api/hosts').set(auth).expect(200);
  assert.equal(list.body.hosts[0].hostKey.key, undefined);
  assert.equal(list.body.results['srv-a'].incus1.ok, true);
  const runs = await request(app).get('/api/runs').set(auth).expect(200);
  await request(app).get(`/api/runs/${runs.body[0].id}/log`).set(auth).expect(200).expect('content-type', /text\/plain/);
  await request(app).post('/api/scan').set(auth).send({ member: 'incus1' }).expect(400);
  await request(app).delete('/api/hosts/srv-a/incus1').set(auth).expect(200);
  await request(app).delete('/api/hosts/srv-a/incus1').set(auth).expect(404);
  assert.deepEqual((await request(app).get('/api/hosts').set(auth)).body.results, {});
});
