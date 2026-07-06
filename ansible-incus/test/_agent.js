import request from 'supertest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

export async function makeApp({ folders = [] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 'test-secret';
  cfg.playbookFolders = folders;
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  return { app: createApp({ configPath, usersPath }), configPath, dir };
}

export async function loggedInAgent(app, password = 'pw', username = 'admin') {
  const agent = request.agent(app);
  const res = await agent.post('/login').send({ username, password });
  if (res.status !== 200) throw new Error('login failed in test helper');
  return agent;
}
