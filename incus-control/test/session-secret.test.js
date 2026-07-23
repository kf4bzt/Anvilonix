import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { createApp } from '../server.js';

test('fails closed with 500 when sessionSecret is unset', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'icp-nosecret-'));
  const configPath = join(dir, 'config.json');
  const cfg = defaultConfig(); // sessionSecret defaults to ''
  await saveConfig(configPath, cfg);
  const app = createApp({ configPath, usersPath: join(dir, 'users.json'), serversPath: join(dir, 'servers.json') });
  const res = await request(app).get('/api/me');
  assert.equal(res.status, 500);
});
