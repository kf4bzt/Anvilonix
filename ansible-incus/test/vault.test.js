import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { isVaultEncrypted } from '../lib/vault.js';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';
import { createUserStore } from '../lib/userStore.js';
import { createApp } from '../server.js';

test('isVaultEncrypted detects the header', () => {
  assert.equal(isVaultEncrypted('$ANSIBLE_VAULT;1.1;AES256\n...'), true);
  assert.equal(isVaultEncrypted('---\n- hosts: all\n'), false);
});

function fakeVault({ code = 0, out = '', err = '' } = {}) {
  const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = { write() {}, end() {} };
  queueMicrotask(() => { if (out) c.stdout.emit('data', Buffer.from(out)); if (err) c.stderr.emit('data', Buffer.from(err)); c.emit('close', code); });
  return c;
}
async function appWith(makeChild, { vaultFile = '/tmp/vp' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'vault-'));
  const pbdir = await mkdtemp(join(tmpdir(), 'pb-'));
  await writeFile(join(pbdir, 'secret.yml'), '$ANSIBLE_VAULT;1.1;AES256\nabc\n');
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');
  const cfg = defaultConfig(); cfg.sessionSecret = 's';
  cfg.playbookFolders = [{ id: 'f1', label: 'T', path: pbdir }]; cfg.vaultPasswordFile = vaultFile;
  await saveConfig(configPath, cfg);
  const store = createUserStore(usersPath);
  await store.add({ username: 'admin', passwordHash: await hashPassword('pw'), role: 'admin' });
  return { app: createApp({ configPath, usersPath, spawn: () => makeChild() }), pbdir };
}
async function agent(app) { const a = request.agent(app); await a.post('/login').send({ username: 'admin', password: 'pw' }); return a; }

test('decrypt returns plaintext via ansible-vault view', async () => {
  const { app } = await appWith(() => fakeVault({ code: 0, out: '---\nsecret: yes\n' }));
  const a = await agent(app);
  const res = await a.post('/api/vault/decrypt').send({ folderId: 'f1', name: 'secret.yml' });
  assert.equal(res.status, 200);
  assert.match(res.body.content, /secret: yes/);
});

test('decrypt 400s when no vault password file is configured', async () => {
  const { app } = await appWith(() => fakeVault(), { vaultFile: null });
  const a = await agent(app);
  const res = await a.post('/api/vault/decrypt').send({ folderId: 'f1', name: 'secret.yml' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /vault password file/);
});

test('encrypt writes plaintext then encrypts in place', async () => {
  const { app, pbdir } = await appWith(() => fakeVault({ code: 0 }));
  const a = await agent(app);
  const res = await a.post('/api/vault/encrypt').send({ folderId: 'f1', name: 'secret.yml', content: '---\nx: 1\n' });
  assert.equal(res.status, 200);
  // the plaintext was written before the (faked) encrypt ran
  assert.match(await readFile(join(pbdir, 'secret.yml'), 'utf8'), /x: 1/);
});

test('encrypt 400s with no vault password file and leaves the file untouched', async () => {
  const { app, pbdir } = await appWith(() => fakeVault(), { vaultFile: null });
  const a = await agent(app);
  const before = await readFile(join(pbdir, 'secret.yml'), 'utf8');
  const res = await a.post('/api/vault/encrypt').send({ folderId: 'f1', name: 'secret.yml', content: '---\nplain: true\n' });
  assert.equal(res.status, 400);
  assert.equal(await readFile(join(pbdir, 'secret.yml'), 'utf8'), before); // original (encrypted) unchanged, no plaintext written
});

test('vault endpoints require auth', async () => {
  const { app } = await appWith(() => fakeVault());
  assert.equal((await request(app).post('/api/vault/decrypt').send({ folderId: 'f1', name: 'secret.yml' })).status, 401);
});
