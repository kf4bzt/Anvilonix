import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, saveConfig } from '../lib/config.js';
import { createUserStore } from '../lib/userStore.js';
import { createInitialSetup } from '../lib/initialSetup.js';
import { createApp } from '../server.js';

async function emptyApp(setupEnv = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'icp-setup-'));
  const configPath = join(dir, 'config.json');
  const cfg = defaultConfig();
  cfg.sessionSecret = 'test-secret';
  await saveConfig(configPath, cfg);
  const at = (name) => join(dir, name);
  const app = createApp({ configPath, usersPath: at('users.json'), serversPath: at('servers.json'), templatesPath: at('templates.json'),
    topologyDataPath: at('topology.json'), recoveryMetadataPath: at('recovery.json'), operationalDataPath: at('operations.json'),
    alertDataPath: at('alerts.json'), updatesDataPath: at('updates.json'), assistantConfigDataPath: at('assistant.json'),
    assistantUsageDataPath: at('usage.json'), gitopsDataPath: at('gitops.json'), clientFactory: () => ({}),
    fetchLatestIncusVersion: async () => null, setupTokenPath: at('setup-token'), setupEnv });
  return { app, dir, tokenPath: at('setup-token'), users: createUserStore(at('users.json')) };
}

const quiet = () => {};

test('a new install reports setup required and issues a private setup token', async () => {
  const { app, tokenPath } = await emptyApp();
  assert.deepEqual((await app.locals.initialSetup.start()), { required: true });
  assert.deepEqual((await request(app).get('/api/setup/status')).body, { required: true });
  const token = (await readFile(tokenPath, 'utf8')).trim();
  assert.ok(token.length >= 32);
  assert.equal((await stat(tokenPath)).mode & 0o777, 0o600);
});

test('the setup token creates exactly one administrator, then setup closes', async () => {
  const { app, tokenPath, users } = await emptyApp();
  await app.locals.initialSetup.start();
  const token = (await readFile(tokenPath, 'utf8')).trim();

  const created = await request(app).post('/api/setup/admin').send({ token, username: 'owner', password: 'correct horse battery' });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, { username: 'owner', role: 'admin' });
  assert.equal((await users.list())[0].role, 'admin');
  await assert.rejects(stat(tokenPath), { code: 'ENOENT' });

  assert.deepEqual((await request(app).get('/api/setup/status')).body, { required: false });
  const again = await request(app).post('/api/setup/admin').send({ token, username: 'second', password: 'correct horse battery' });
  assert.equal(again.status, 409);
  assert.equal((await users.list()).length, 1);
  assert.equal((await request(app).post('/login').send({ username: 'owner', password: 'correct horse battery' })).status, 200);
});

test('setup rejects a wrong token, weak passwords and invalid usernames', async () => {
  const { app, tokenPath, users } = await emptyApp();
  await app.locals.initialSetup.start();
  const token = (await readFile(tokenPath, 'utf8')).trim();
  assert.equal((await request(app).post('/api/setup/admin').send({ token: 'wrong', username: 'owner', password: 'correct horse battery' })).status, 403);
  assert.equal((await request(app).post('/api/setup/admin').send({ token, username: 'owner', password: 'short' })).status, 400);
  assert.equal((await request(app).post('/api/setup/admin').send({ token, username: 'bad name', password: 'correct horse battery' })).status, 400);
  assert.equal((await users.list()).length, 0);
});

test('repeated wrong setup tokens are rate limited', async () => {
  const { app } = await emptyApp();
  await app.locals.initialSetup.start();
  for (let i = 0; i < 5; i++) await request(app).post('/api/setup/admin').send({ token: 'wrong', username: 'owner', password: 'correct horse battery' });
  assert.equal((await request(app).post('/api/setup/admin').send({ token: 'wrong', username: 'owner', password: 'correct horse battery' })).status, 429);
});

test('setup is unavailable until a token has been issued', async () => {
  const { app } = await emptyApp();
  const res = await request(app).post('/api/setup/admin').send({ token: 'anything', username: 'owner', password: 'correct horse battery' });
  assert.equal(res.status, 409);
});

test('INITIAL_ADMIN settings create the administrator at startup without a token', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'icp-setup-env-'));
  await writeFile(join(dir, 'admin-password'), 'from a secret file\n');
  const { app, tokenPath, users } = await emptyApp({ INITIAL_ADMIN_USERNAME: 'owner', INITIAL_ADMIN_PASSWORD_FILE: join(dir, 'admin-password') });
  assert.deepEqual(await app.locals.initialSetup.start(), { required: false, created: 'owner' });
  await assert.rejects(stat(tokenPath), { code: 'ENOENT' });
  assert.equal((await users.list()).length, 1);
  assert.equal((await request(app).post('/login').send({ username: 'owner', password: 'from a secret file' })).status, 200);
});

test('INITIAL_ADMIN settings are ignored once users exist', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'icp-setup-existing-'));
  const users = createUserStore(join(dir, 'users.json'));
  await users.add({ username: 'existing', passwordHash: 'x', role: 'admin' });
  const setup = createInitialSetup({ getUserStore: () => users, tokenPath: join(dir, 'setup-token'), log: quiet,
    env: { INITIAL_ADMIN_USERNAME: 'owner', INITIAL_ADMIN_PASSWORD: 'correct horse battery' } });
  assert.deepEqual(await setup.start(), { required: false });
  assert.deepEqual((await users.list()).map((u) => u.username), ['existing']);
});

test('invalid INITIAL_ADMIN settings fail startup instead of opening token setup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'icp-setup-invalid-'));
  const users = createUserStore(join(dir, 'users.json'));
  const setup = createInitialSetup({ getUserStore: () => users, tokenPath: join(dir, 'setup-token'), log: quiet,
    env: { INITIAL_ADMIN_USERNAME: 'owner', INITIAL_ADMIN_PASSWORD: 'short' } });
  await assert.rejects(setup.start(), /12–1024/);
  await assert.rejects(stat(join(dir, 'setup-token')), { code: 'ENOENT' });
});

test('concurrent setup requests create only one administrator', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'icp-setup-race-'));
  const users = createUserStore(join(dir, 'users.json'));
  const setup = createInitialSetup({ getUserStore: () => users, tokenPath: join(dir, 'setup-token'), log: quiet, newToken: () => 't'.repeat(32) });
  await setup.start();
  const results = await Promise.allSettled(['a', 'b', 'c'].map((u) => setup.createAdmin({ token: 't'.repeat(32), username: u, password: 'correct horse battery' })));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await users.list()).length, 1);
});
