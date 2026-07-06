import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { hashPassword, verifyPassword } from '../auth/auth.js';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

async function appWithUser(username, pw) {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 'test-secret';
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username, passwordHash: await hashPassword(pw), role: 'admin' });
  return createApp({ configPath, usersPath });
}

test('hash/verify round-trip', async () => {
  const h = await hashPassword('hunter2');
  assert.equal(await verifyPassword('hunter2', h), true);
  assert.equal(await verifyPassword('wrong', h), false);
});

test('protected route rejects without session', async () => {
  const app = await appWithUser('admin', 'hunter2');
  const res = await request(app).get('/api/config');
  assert.equal(res.status, 401);
});

test('login then access protected route', async () => {
  const app = await appWithUser('admin', 'hunter2');
  const agent = request.agent(app);
  const bad = await agent.post('/login').send({ username: 'admin', password: 'nope' });
  assert.equal(bad.status, 401);
  const ok = await agent.post('/login').send({ username: 'admin', password: 'hunter2' });
  assert.equal(ok.status, 200);
  const res = await agent.get('/api/config');
  assert.equal(res.status, 200);
  assert.equal(res.body.passwordHash, undefined);
  assert.equal(res.body.sessionSecret, undefined);
});

test('logout clears the session', async () => {
  const app = await appWithUser('admin', 'hunter2');
  const agent = request.agent(app);
  const login = await agent.post('/login').send({ username: 'admin', password: 'hunter2' });
  assert.equal(login.status, 200);
  const before = await agent.get('/api/config');
  assert.equal(before.status, 200);
  const logout = await agent.post('/logout');
  assert.equal(logout.status, 200);
  const after = await agent.get('/api/config');
  assert.equal(after.status, 401);
});

test('verifyPassword with empty/null hash', async () => {
  assert.equal(await verifyPassword('anything', null), false);
  assert.equal(await verifyPassword('anything', undefined), false);
});
