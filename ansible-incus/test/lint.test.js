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

function fakeLint({ code = 0, out = '' } = {}) {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { write() {}, end() {} };
  queueMicrotask(() => { if (out) c.stdout.emit('data', Buffer.from(out)); c.emit('close', code); });
  return c;
}
async function appWith(makeChild) {
  const dir = await mkdtemp(join(tmpdir(), 'lint-'));
  const pbdir = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pbdir, 'site.yml'), '---\n[]\n');
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's';
  cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pbdir }];
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  return createApp({ configPath, usersPath, spawn: () => makeChild() });
}
async function agent(app) { const a = request.agent(app); await a.post('/login').send({ username: 'admin', password: 'pw' }); return a; }

test('lint returns ok + output', async () => {
  const app = await appWith(() => fakeLint({ code: 0, out: 'Passed' }));
  const a = await agent(app);
  const res = await a.post('/api/playbooks/site.yml/lint?folderId=f1').send({});
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.match(res.body.output, /Passed/);
});

test('lint reports failures (non-zero exit)', async () => {
  const app = await appWith(() => fakeLint({ code: 2, out: 'violations found' }));
  const a = await agent(app);
  const res = await a.post('/api/playbooks/site.yml/lint?folderId=f1').send({});
  assert.equal(res.body.ok, false);
  assert.match(res.body.output, /violations/);
});

test('lint rejects unknown folder / requires auth', async () => {
  const app = await appWith(() => fakeLint());
  assert.equal((await request(app).post('/api/playbooks/site.yml/lint?folderId=f1')).status, 401);
  const a = await agent(app);
  assert.equal((await a.post('/api/playbooks/site.yml/lint?folderId=nope')).status, 400);
});
