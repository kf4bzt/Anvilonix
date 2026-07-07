import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

async function appWithInventory() {
  const dir = await mkdtemp(join(tmpdir(), 'inv-'));
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const inventoryPath = join(dir, 'inventory.ini');
  const cfg = defaultConfig();
  cfg.sessionSecret = 's';
  cfg.inventoryPath = inventoryPath;
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  return { app: createApp({ configPath, usersPath }), inventoryPath };
}
async function agent(app) {
  const a = request.agent(app);
  await a.post('/login').send({ username: 'admin', password: 'pw' });
  return a;
}

test('GET /api/inventory returns empty model when file is missing', async () => {
  const { app } = await appWithInventory();
  const a = await agent(app);
  const res = await a.get('/api/inventory');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { sections: [] });
});

test('PUT then GET round-trips and persists to disk', async () => {
  const { app, inventoryPath } = await appWithInventory();
  const a = await agent(app);
  const model = { sections: [
    { type: 'group', name: 'web', entries: [{ type: 'host', name: 'web01', vars: { ansible_user: 'admin' } }] },
  ]};
  assert.equal((await a.put('/api/inventory').send(model)).status, 200);
  const disk = await readFile(inventoryPath, 'utf8');
  assert.equal(disk, '[web]\nweb01 ansible_user=admin\n');
  const back = await a.get('/api/inventory');
  assert.equal(back.body.sections[0].entries[0].name, 'web01');
});

test('inventory routes require auth', async () => {
  const { app } = await appWithInventory();
  assert.equal((await request(app).get('/api/inventory')).status, 401);
});
