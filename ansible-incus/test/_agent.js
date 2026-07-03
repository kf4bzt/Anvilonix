import request from 'supertest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createApp } from '../server.js';

export async function makeApp({ folders = [] } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(dir, 'config.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 'test-secret';
  cfg.passwordHash = await hashPassword('pw');
  cfg.playbookFolders = folders;
  await saveConfig(configPath, cfg);
  return { app: createApp({ configPath }), configPath, dir };
}

export async function loggedInAgent(app, password = 'pw') {
  const agent = request.agent(app);
  const res = await agent.post('/login').send({ password });
  if (res.status !== 200) throw new Error('login failed in test helper');
  return agent;
}
