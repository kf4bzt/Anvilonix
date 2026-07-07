import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

function fakeCron() {
  return { validate: (e) => e !== 'bad cron', schedule: () => ({ stop() {} }) };
}
function fakeChild() {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  queueMicrotask(() => { c.stdout.emit('data', Buffer.from('ok\n')); c.emit('close', 0, null); });
  return c;
}

async function appWith() {
  const dir = await mkdtemp(join(tmpdir(), 'sc-'));
  const pbdir = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pbdir, 'site.yml'), '---\n[]\n');
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 's';
  cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pbdir }];
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  return createApp({ configPath, usersPath, cron: fakeCron(), schedulesPath: join(dir, 'schedules.json'), spawn: () => fakeChild() });
}
async function agent(app) { const a = request.agent(app); await a.post('/login').send({ username: 'admin', password: 'pw' }); return a; }

test('schedules require auth', async () => {
  const app = await appWith();
  assert.equal((await request(app).get('/api/schedules')).status, 401);
});

test('CRUD + cron validation', async () => {
  const app = await appWith();
  const a = await agent(app);
  assert.equal((await a.post('/api/schedules').send({ folderId: 'f1', playbook: 'site.yml', cron: 'bad cron' })).status, 400);
  const created = await a.post('/api/schedules').send({ folderId: 'f1', playbook: 'site.yml', cron: '0 2 * * *' });
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.equal((await a.get('/api/schedules')).body.length, 1);
  assert.equal((await a.put(`/api/schedules/${id}`).send({ enabled: false })).body.enabled, false);
  assert.equal((await a.delete(`/api/schedules/${id}`)).status, 200);
  assert.equal((await a.get('/api/schedules')).body.length, 0);
});

test('firing a schedule runs the playbook and records the result', async () => {
  const app = await appWith();
  const a = await agent(app);
  const created = await a.post('/api/schedules').send({ folderId: 'f1', playbook: 'site.yml', cron: '0 2 * * *' });
  await app.locals.scheduler.fire(created.body.id);
  // wait for the fake run to complete and the schedule to be updated
  let last = null;
  for (let i = 0; i < 20; i++) {
    last = (await a.get('/api/schedules')).body[0]?.lastResult;
    if (last) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(last, 'success');
});
