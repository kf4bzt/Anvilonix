import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';
import request from 'supertest';

function fakeChild({ code = 0, autoclose = true } = {}) {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  c.kill = () => c.emit('close', null, 'SIGTERM');
  if (autoclose) queueMicrotask(() => { c.stdout.emit('data', Buffer.from('ok: [host]\n')); c.emit('close', code, null); });
  return c;
}

async function appWith({ folders = [], makeChild = () => fakeChild() } = {}) {
  const cdir = await mkdtemp(join(tmpdir(), 'acp-'));
  const configPath = join(cdir, 'config.json');
  const usersPath = join(cdir, 'users.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 's'; cfg.playbookFolders = folders;
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  const runsDir = await mkdtemp(join(tmpdir(), 'runs-'));
  return createApp({ configPath, usersPath, runsDir, spawn: () => makeChild() });
}
async function agent(app) {
  const a = request.agent(app);
  await a.post('/login').send({ username: 'admin', password: 'pw' });
  return a;
}

test('adhoc run streams to history and log', async () => {
  const app = await appWith();
  const a = await agent(app);
  const res = await a.post('/api/run/adhoc').send({ pattern: 'all', module: 'ping' });
  assert.equal(res.status, 202);
  const runId = res.body.runId;
  // wait for the fake child to finish
  for (let i = 0; i < 20 && (await a.get('/api/history')).body[0]?.status === 'running'; i++) await sleep(10);
  const hist = await a.get('/api/history');
  assert.equal(hist.body[0].id, runId);
  assert.equal(hist.body[0].status, 'success');
  const log = await a.get(`/api/history/${runId}/log`);
  assert.match(log.text, /ok: \[host\]/);
});

test('playbook run rejects unknown folder and traversal name', async () => {
  const app = await appWith({ folders: [] });
  const a = await agent(app);
  assert.equal((await a.post('/api/run/playbook').send({ folderId: 'nope', name: 'x.yml' })).status, 400);
});

test('concurrency: second run of same target is 409, then cancel', async () => {
  const app = await appWith({ makeChild: () => fakeChild({ autoclose: false }) });
  const a = await agent(app);
  const first = await a.post('/api/run/adhoc').send({ pattern: 'all', module: 'ping' });
  assert.equal(first.status, 202);
  const second = await a.post('/api/run/adhoc').send({ pattern: 'all', module: 'ping' });
  assert.equal(second.status, 409);
  const cancel = await a.post(`/api/run/${first.body.runId}/cancel`).send({});
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.cancelled, true);
});

test('ws-ticket requires auth and returns a token', async () => {
  const app = await appWith();
  assert.equal((await request(app).get('/api/ws-ticket')).status, 401);
  const a = await agent(app);
  const res = await a.get('/api/ws-ticket');
  assert.equal(res.status, 200);
  assert.match(res.body.ticket, /^[0-9a-f]{48}$/);
});

test('playbook run rejects a traversal name via sanitizeName', async () => {
  const tmpPath = await mkdtemp(join(tmpdir(), 'folder-'));
  const folder = { id: 'f1', label: 'T', path: tmpPath };
  const app = await appWith({ folders: [folder] });
  const a = await agent(app);
  const res = await a.post('/api/run/playbook').send({ folderId: 'f1', name: '../../etc/passwd' });
  assert.equal(res.status, 400);
});

test('cancel with a malformed run id returns 400', async () => {
  const app = await appWith();
  const a = await agent(app);
  const res = await a.post('/api/run/not-a-valid-uuid/cancel').send({});
  assert.equal(res.status, 400);
});

test('log fetch for a well-formed but nonexistent run id returns 404', async () => {
  const app = await appWith();
  const a = await agent(app);
  const res = await a.get('/api/history/00000000-0000-0000-0000-000000000000/log');
  assert.equal(res.status, 404);
});
