import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword, requireRole, ROLE_RANK } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { seedAdminFromLegacy } from '../lib/migrateAdmin.js';
import { createApp } from '../server.js';

async function appWithUsers(users = []) {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's';
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  for (const u of users) await store.add({ username: u.username, passwordHash: await hashPassword(u.pw), role: u.role });
  return { app: createApp({ configPath, usersPath }), configPath, usersPath };
}
async function login(app, username, pw) {
  const a = request.agent(app);
  const r = await a.post('/login').send({ username, password: pw });
  return { agent: a, res: r };
}

test('ROLE_RANK ordering + requireRole 403 below threshold', () => {
  assert.ok(ROLE_RANK.admin > ROLE_RANK.operator && ROLE_RANK.operator > ROLE_RANK.viewer);
  const mw = requireRole('operator');
  let code; const res = { status(c) { code = c; return this; }, json() {} };
  mw({ session: { role: 'viewer' } }, res, () => { code = 'next'; });
  assert.equal(code, 403);
  let ok = false; mw({ session: { role: 'admin' } }, res, () => { ok = true; });
  assert.equal(ok, true);
  mw({ session: {} }, res, () => { code = 'next'; }); assert.equal(code, 403);
  mw({ session: { role: 'nope' } }, res, () => { code = 'next'; }); assert.equal(code, 403);
});

test('login by username (case-insensitive), bad password 401 generic, /api/me', async () => {
  const { app } = await appWithUsers([{ username: 'Alice', pw: 'pw', role: 'operator' }]);
  assert.equal((await request(app).post('/login').send({ username: 'alice', password: 'nope' })).status, 401);
  assert.equal((await request(app).post('/login').send({ username: 'nobody', password: 'pw' })).status, 401);
  const { agent, res } = await login(app, 'ALICE', 'pw');
  assert.equal(res.status, 200);
  assert.equal(res.body.role, 'operator');
  const me = await agent.get('/api/me');
  assert.deepEqual(me.body, { username: 'Alice', role: 'operator' });
});

test('change own password then re-login', async () => {
  const { app } = await appWithUsers([{ username: 'bob', pw: 'old', role: 'viewer' }]);
  const { agent } = await login(app, 'bob', 'old');
  assert.equal((await agent.put('/api/me/password').send({ currentPassword: 'wrong', newPassword: 'new' })).status, 400);
  assert.equal((await agent.put('/api/me/password').send({ currentPassword: 'old' })).status, 400);
  assert.equal((await agent.put('/api/me/password').send({ currentPassword: 'old', newPassword: 'new' })).status, 200);
  assert.equal((await request(app).post('/login').send({ username: 'bob', password: 'new' })).status, 200);
});

test('seedAdminFromLegacy migrates the old shared password to an admin user', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const usersPath = join(dir, 'users.json');
  const store = createUserStore(usersPath);
  const cfg = defaultConfig(); cfg.passwordHash = await hashPassword('legacy');
  assert.equal(await seedAdminFromLegacy({ userStore: store, cfg }), true);
  const app = createApp({ configPath: 'config.example.json', usersPath });
  const r = await request(app).post('/login').send({ username: 'admin', password: 'legacy' });
  assert.equal(r.status, 200);
  assert.equal(r.body.role, 'admin');
  // idempotent: no second seed once a user exists
  assert.equal(await seedAdminFromLegacy({ userStore: store, cfg }), false);
});
