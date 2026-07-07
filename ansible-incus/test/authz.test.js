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

function fakeChild() {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  queueMicrotask(() => { c.stdout.emit('data', Buffer.from('ok\n')); c.emit('close', 0, null); });
  return c;
}
async function app() {
  const dir = await mkdtemp(join(tmpdir(), 'authz-'));
  const pb = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pb, 'a.yml'), '---\n[]\n');
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's';
  cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pb }];
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'v', passwordHash: await hashPassword('pw'), role: 'viewer' });
  await store.add({ username: 'o', passwordHash: await hashPassword('pw'), role: 'operator' });
  await store.add({ username: 'a', passwordHash: await hashPassword('pw'), role: 'admin' });
  return createApp({ configPath, usersPath, spawn: () => fakeChild(),
    cron: { validate: () => true, schedule: () => ({ stop() {} }) } });
}
async function as(a, name) { const ag = request.agent(a); await ag.post('/login').send({ username: name, password: 'pw' }); return ag; }

test('viewer: reads ok, run/edit/vault forbidden', async () => {
  const a = await app(); const v = await as(a, 'v');
  assert.equal((await v.get('/api/playbooks?folderId=f1')).status, 200);
  assert.equal((await v.get('/api/history')).status, 200);
  assert.equal((await v.get('/api/ws-ticket')).status, 200);
  assert.equal((await v.post('/api/run/playbook').send({ folderId: 'f1', name: 'a.yml' })).status, 403);
  assert.equal((await v.post('/api/playbooks?folderId=f1').send({ name: 'b.yml', content: '---\n[]\n' })).status, 403);
  assert.equal((await v.post('/api/vault/decrypt').send({ folderId: 'f1', name: 'a.yml' })).status, 403);
  assert.equal((await v.post('/api/run/adhoc').send({ pattern: 'all', module: 'ping' })).status, 403);
  assert.equal((await v.post('/api/run/00000000-0000-0000-0000-000000000000/cancel').send({})).status, 403);
  assert.equal((await v.put('/api/playbooks/a.yml?folderId=f1').send({ content: '---\n[]\n' })).status, 403);
  assert.equal((await v.delete('/api/playbooks/a.yml?folderId=f1')).status, 403);
  assert.equal((await v.put('/api/inventory').send({ sections: [] })).status, 403);
  assert.equal((await v.post('/api/schedules').send({ folderId: 'f1', playbook: 'a.yml', cron: '0 2 * * *' })).status, 403);
  assert.equal((await v.put('/api/schedules/x').send({ enabled: false })).status, 403);
  assert.equal((await v.delete('/api/schedules/x')).status, 403);
  assert.equal((await v.post('/api/playbooks/a.yml/lint?folderId=f1').send({})).status, 403);
  assert.equal((await v.post('/api/vault/encrypt').send({ folderId: 'f1', name: 'a.yml', content: 'x' })).status, 403);
  assert.equal((await v.post('/api/folders').send({ label: 'x', path: '/tmp' })).status, 403);
});

test('operator: run/edit ok, users/config/folders forbidden', async () => {
  const a = await app(); const o = await as(a, 'o');
  assert.equal((await o.post('/api/run/playbook').send({ folderId: 'f1', name: 'a.yml' })).status, 202);
  assert.equal((await o.post('/api/playbooks?folderId=f1').send({ name: 'b.yml', content: '---\n[]\n' })).status, 201);
  assert.equal((await o.put('/api/config').send({ controllerIp: '10.0.0.1' })).status, 403);
  assert.equal((await o.post('/api/folders').send({ label: 'x', path: '/tmp' })).status, 403);
  assert.equal((await o.put('/api/inventory').send({ sections: [] })).status, 200);
  assert.equal((await o.post('/api/schedules').send({ folderId: 'f1', playbook: 'a.yml', cron: '0 2 * * *' })).status, 201);
});

test('admin: config + folders allowed', async () => {
  const a = await app(); const ad = await as(a, 'a');
  assert.equal((await ad.put('/api/config').send({ controllerIp: '10.0.0.2' })).status, 200);
  assert.equal((await ad.post('/api/folders').send({ label: 'x', path: '/tmp' })).status, 201);
});
