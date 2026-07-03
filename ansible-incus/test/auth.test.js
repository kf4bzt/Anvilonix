import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { hashPassword, verifyPassword } from '../auth/auth.js';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { createApp } from '../server.js';

async function appWithPassword(pw) {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const p = join(dir, 'config.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 'test-secret';
  cfg.passwordHash = await hashPassword(pw);
  await saveConfig(p, cfg);
  return createApp({ configPath: p });
}

test('hash/verify round-trip', async () => {
  const h = await hashPassword('hunter2');
  assert.equal(await verifyPassword('hunter2', h), true);
  assert.equal(await verifyPassword('wrong', h), false);
});

test('protected route rejects without session', async () => {
  const app = await appWithPassword('hunter2');
  const res = await request(app).get('/api/config');
  assert.equal(res.status, 401);
});

test('login then access protected route', async () => {
  const app = await appWithPassword('hunter2');
  const agent = request.agent(app);
  const bad = await agent.post('/login').send({ password: 'nope' });
  assert.equal(bad.status, 401);
  const ok = await agent.post('/login').send({ password: 'hunter2' });
  assert.equal(ok.status, 200);
  const res = await agent.get('/api/config');
  assert.equal(res.status, 200);
});
