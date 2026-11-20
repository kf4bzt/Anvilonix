import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

test('administrators create tokens shown once; tokens act with their role, without a cookie', async () => {
  const { app: a, dir } = await makeApp({ users: [{ username: 'op', role: 'operator' }] });
  const admin = await loggedInAgent(a);
  const op = await loggedInAgent(a, 'pw', 'op');
  assert.equal((await op.post('/api/tokens').send({ name: 'x', role: 'viewer' })).status, 403);
  for (const bad of [{ name: '', role: 'viewer' }, { name: 'ok', role: 'root' }, { name: 'ok', role: 'viewer', expiresInDays: 0.5 }, { name: 'bad/name', role: 'viewer' }]) assert.equal((await admin.post('/api/tokens').send(bad)).status, 400);
  const made = (await admin.post('/api/tokens').send({ name: 'Deploy', role: 'operator', expiresInDays: 30 }).expect(201)).body;
  assert.match(made.token, /^anx_[a-f0-9]{12}_[A-Za-z0-9_-]{43}$/);
  assert.equal((await readFile(join(dir, 'api-tokens.json'), 'utf8')).includes(made.token.split('_')[2]), false);
  assert.equal((await admin.post('/api/tokens').send({ name: 'deploy', role: 'viewer' })).status, 400, 'names are unique');
  const listed = (await admin.get('/api/tokens').expect(200)).body;
  assert.deepEqual(listed.map((t) => [t.name, t.role, t.prefix]), [['Deploy', 'operator', made.prefix]]);
  assert.equal(JSON.stringify(listed).includes('hash'), false);

  const me = await request(a).get('/api/me').set('authorization', `Bearer ${made.token}`).expect(200);
  assert.equal(me.body.username, 'token:Deploy');
  assert.equal(me.body.role, 'operator');
  assert.equal(me.headers['set-cookie'], undefined, 'no session cookie for token requests');
  assert.equal((await request(a).get('/api/servers').set('authorization', `Bearer ${made.token}`)).status, 200);
  // Operator rights, not admin; and never account management.
  assert.equal((await request(a).get('/api/alert-config').set('authorization', `Bearer ${made.token}`)).status, 403);
  for (const p of ['/api/users', '/api/tokens', '/api/me/2fa']) assert.equal((await request(a).get(p).set('authorization', `Bearer ${made.token}`)).status, 403, p);
  assert.equal((await request(a).put('/api/me/password').set('authorization', `Bearer ${made.token}`).send({})).status, 403);
  assert.equal((await request(a).get('/api/me').set('authorization', `Bearer ${made.token.slice(0, -1)}x`)).status, 401);
  assert.equal((await request(a).get('/api/me').set('authorization', 'Bearer anx_nonsense')).status, 401);

  await admin.delete(`/api/tokens/${made.id}`).expect(200);
  assert.equal((await request(a).get('/api/me').set('authorization', `Bearer ${made.token}`)).status, 401);
});

test('an admin token can manage instances but still not tokens or users; expiry ends it', async () => {
  let now = Date.UTC(2026, 10, 20);
  const { createApiTokenStore } = await import('../lib/apiTokens.js');
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const store = createApiTokenStore(join(await mkdtemp(join(tmpdir(), 'tok-')), 'api-tokens.json'), { clock: () => now });
  const t = await store.create({ name: 'Script', role: 'admin', expiresInDays: 1, createdBy: 'admin' });
  assert.equal((await store.verify(t.token)).role, 'admin');
  now += 2 * 86400000;
  assert.equal(await store.verify(t.token), null);
  const { app: a } = await makeApp({});
  const admin = await loggedInAgent(a);
  const tok = (await admin.post('/api/tokens').send({ name: 'Automation', role: 'admin' }).expect(201)).body.token;
  assert.equal((await request(a).get('/api/alert-config').set('authorization', `Bearer ${tok}`)).status, 200);
  assert.equal((await request(a).post('/api/tokens').set('authorization', `Bearer ${tok}`).send({ name: 'x', role: 'admin' })).status, 403);
  assert.equal((await request(a).post('/api/users').set('authorization', `Bearer ${tok}`).send({ username: 'evil', password: 'x'.repeat(12), role: 'admin' })).status, 403);
});
