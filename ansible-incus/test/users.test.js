import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

async function app(extra = []) {
  const dir = await mkdtemp(join(tmpdir(), 'usr-'));
  const configPath = join(dir, 'config.json'); const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's'; await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'root', passwordHash: await hashPassword('pw'), role: 'admin' });
  for (const u of extra) await store.add({ username: u.username, passwordHash: await hashPassword('pw'), role: u.role });
  return { app: createApp({ configPath, usersPath }), store };
}
async function admin(a) { const ag = request.agent(a); await ag.post('/login').send({ username: 'root', password: 'pw' }); return ag; }

test('admin CRUD: create, list, dup 409, role change, delete', async () => {
  const { app: a } = await app();
  const ad = await admin(a);
  const created = await ad.post('/api/users').send({ username: 'jo', password: 'pw', role: 'operator' });
  assert.equal(created.status, 201);
  assert.equal(created.body.passwordHash, undefined);

  // GET /api/users: list is an array, contains the created user, no passwordHash leaked
  const list = await ad.get('/api/users');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body), 'body is array');
  assert.ok(list.body.some((u) => u.id === created.body.id), 'created user appears in list');
  assert.ok(list.body.every((u) => u.passwordHash === undefined), 'no passwordHash in list');

  // invalid username charset (shared USERNAME_RE) → 400
  assert.equal((await ad.post('/api/users').send({ username: 'has space', password: 'pw', role: 'viewer' })).status, 400);
  assert.equal((await ad.post('/api/users').send({ username: 'jo', password: 'pw', role: 'viewer' })).status, 409);
  assert.equal((await ad.put(`/api/users/${created.body.id}`).send({ role: 'viewer' })).body.role, 'viewer');
  assert.equal((await ad.delete(`/api/users/${created.body.id}`)).status, 200);
});

test('guardrails: last admin cannot be demoted/deleted; cannot delete self', async () => {
  const { app: a, store } = await app();
  const ad = await admin(a);
  const root = await store.getByUsername('root');
  // (c) last-admin demotion via PUT is blocked
  assert.equal((await ad.put(`/api/users/${root.id}`).send({ role: 'operator' })).status, 400);
  // self-delete guard fires here (root is the authenticated user); last-admin guard is not the gating check
  assert.equal((await ad.delete(`/api/users/${root.id}`)).status, 400); // self-guard fires
});

test('guardrails: admin CAN be deleted when another admin remains; self-delete is blocked', async () => {
  const { app: a, store } = await app([{ username: 'boss', role: 'admin' }]);
  const boss = await store.getByUsername('boss');
  const root = await store.getByUsername('root');
  // Authenticate as boss (second admin, not root)
  const ag = request.agent(a);
  await ag.post('/login').send({ username: 'boss', password: 'pw' });
  // (a) boss deletes root: two admins exist → last-admin guard does NOT fire → 200
  assert.equal((await ag.delete(`/api/users/${root.id}`)).status, 200);
  // (b) boss tries to delete themselves: self-delete guard fires → 400
  assert.equal((await ag.delete(`/api/users/${boss.id}`)).status, 400);
});

test('non-admin is forbidden', async () => {
  const { app: a } = await app([{ username: 'op', role: 'operator' }]);
  const ag = request.agent(a); await ag.post('/login').send({ username: 'op', password: 'pw' });
  assert.equal((await ag.get('/api/users')).status, 403);
});
