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
import { setTimeout as sleep } from 'node:timers/promises';

function fakeChild() {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  queueMicrotask(() => { c.stdout.emit('data', Buffer.from('ok\n')); c.emit('close', 0, null); });
  return c;
}
async function app() {
  const dir = await mkdtemp(join(tmpdir(), 'attr-'));
  const pb = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pb, 'a.yml'), '---\n[]\n');
  const configPath = join(dir, 'config.json'); const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's'; cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pb }];
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'opX', passwordHash: await hashPassword('pw'), role: 'operator' });
  return createApp({ configPath, usersPath, schedulesPath: join(dir, 'sch.json'), runsDir: join(dir, 'runs'),
    spawn: () => fakeChild(), cron: { validate: () => true, schedule: () => ({ stop() {} }) } });
}

test('a run records the launching user', async () => {
  const a = request.agent(await app()); await a.post('/login').send({ username: 'opX', password: 'pw' });
  await a.post('/api/run/adhoc').send({ pattern: 'all', module: 'ping' });
  for (let i = 0; i < 20 && (await a.get('/api/history')).body[0]?.status === 'running'; i++) await sleep(10);
  assert.equal((await a.get('/api/history')).body[0].user, 'opX');
});

test('a schedule records createdBy', async () => {
  const a = request.agent(await app()); await a.post('/login').send({ username: 'opX', password: 'pw' });
  const r = await a.post('/api/schedules').send({ folderId: 'f1', playbook: 'a.yml', cron: '0 2 * * *' });
  assert.equal(r.body.createdBy, 'opX');
});
