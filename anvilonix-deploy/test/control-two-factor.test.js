import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeployClient, TWO_FACTOR_MESSAGE } from '../lib/deployClient.js';
import { createConnectionSettings } from '../lib/connectionSettings.js';

// A Control whose account has two-factor sign-in on: /login answers twoFactorRequired.
async function fakeControl(t) {
  let logins = 0;
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/login') { logins++; res.statusCode = 401; return res.end(JSON.stringify({ error: 'two-factor code required', twoFactorRequired: true })); }
    res.statusCode = 401; res.end('{"error":"authentication required"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  return { url: `http://127.0.0.1:${server.address().port}`, logins: () => logins };
}

test('an account with two-factor is reported plainly, once, without retrying', async (t) => {
  const c = await fakeControl(t);
  const client = createDeployClient({ baseUrl: c.url, username: 'deploy', password: 'pw' });
  await assert.rejects(client.listServers(), (e) => e.twoFactor === true && e.message === TWO_FACTOR_MESSAGE);
  assert.equal(c.logins(), 1);
  assert.match(TWO_FACTOR_MESSAGE, /operator role\) without two-factor/);
});

test('the connection test explains two-factor instead of the generic failure', async (t) => {
  const c = await fakeControl(t);
  const dir = await mkdtemp(join(tmpdir(), 'deploy-2fa-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settings = await createConnectionSettings({ path: join(dir, 'connection-settings.json'), secret: 's'.repeat(32) });
  await assert.rejects(settings.test({ url: c.url, username: 'alice', password: 'pw' }), (e) => e.message === TWO_FACTOR_MESSAGE && e.statusCode === 422);
});

test('a failed connection test answers 422 with its message, so a reverse proxy passes it through', async (t) => {
  const express = (await import('express')).default;
  const { settingsRoutes } = await import('../routes/settings.js');
  const c = await fakeControl(t);
  const dir = await mkdtemp(join(tmpdir(), 'deploy-2fa-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settings = await createConnectionSettings({ path: join(dir, 'connection-settings.json'), secret: 's'.repeat(32) });
  const app = express(); app.use(express.json());
  const pass = (_req, _res, next) => next();
  app.use(settingsRoutes({ settings, requireAuth: pass, requireAdmin: pass }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/api/settings/incus-control/test`;
  const post = (body) => fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let res = await post({ url: c.url, username: 'alice', password: 'pw' });
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error, TWO_FACTOR_MESSAGE);
  // A non-Control address (for example the Dashboard) fails with the URL hint.
  const other = http.createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>Dashboard</title>'); });
  await new Promise((r) => other.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => other.close(r)));
  res = await post({ url: `http://127.0.0.1:${other.address().port}`, username: 'deploy', password: 'pw' });
  assert.equal(res.status, 422);
  assert.match((await res.json()).error, /its API, for example http:\/\/incus-control:8080, not the Anvilonix Dashboard/);
});

test('an API token replaces the account: sent on every request, never a sign-in; a revoked token is explained', async (t) => {
  const TOKEN = `anx_${'a'.repeat(12)}_${'b'.repeat(43)}`;
  let revoked = false;
  const seen = [];
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    seen.push([req.url, req.headers.authorization || '', req.headers.cookie || '']);
    if (req.headers.authorization !== `Bearer ${TOKEN}` || revoked) { res.statusCode = 401; return res.end('{"error":"invalid or expired API token"}'); }
    if (req.url === '/api/me') return res.end('{"username":"token:Deploy","role":"operator"}');
    if (req.url === '/api/servers') return res.end('[{"id":"lab"}]');
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const dir = await mkdtemp(join(tmpdir(), 'deploy-token-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settings = await createConnectionSettings({ path: join(dir, 'connection-settings.json'), secret: 's'.repeat(32) });
  await assert.rejects(settings.test({ url, token: 'not-a-token' }), /not an Incus Control API token/);
  assert.deepEqual(await settings.test({ url, token: TOKEN }), { ok: true, serverCount: 1 });
  const saved = await settings.save({ url, token: TOKEN });
  assert.deepEqual([saved.auth, saved.tokenPrefix, saved.username], ['token', TOKEN.slice(0, 16), '']);
  // Saving again without retyping keeps the token.
  assert.equal((await settings.save({ url })).auth, 'token');
  assert.ok(seen.every(([path, auth]) => path !== '/login' && auth === `Bearer ${TOKEN}`));
  assert.deepEqual(await settings.getClient().listServers(), [{ id: 'lab' }]);
  revoked = true;
  await assert.rejects(settings.getClient().listServers(), (e) => e.tokenRejected === true && /revoked, has expired/.test(e.message));
  // A token from the environment is used when nothing is saved.
  const envDir = await mkdtemp(join(tmpdir(), 'deploy-token-env-'));
  t.after(() => rm(envDir, { recursive: true, force: true }));
  const fromEnv = await createConnectionSettings({ path: join(envDir, 'c.json'), secret: 's'.repeat(32), defaults: { url, token: TOKEN, username: '', password: '' } });
  assert.deepEqual([fromEnv.describe().auth, fromEnv.describe().source], ['token', 'environment']);
});
