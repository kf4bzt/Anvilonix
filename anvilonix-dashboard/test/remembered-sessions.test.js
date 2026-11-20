import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp, rm, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {integration} from './_integration.js';
import {createApp} from '../app.js';

// A Control client that remembers the cookies it was created with, like lib/client.js.
function factory(made) {
  return (url, opts = {}) => {
    const cookies = opts.cookies || [['icp', 'control-session-1']];
    made.push(cookies);
    return {cookies: () => cookies, login: async () => ({username: 'alice', role: 'admin'}), request: async (p) => (p === '/api/me' ? {username: 'alice', role: 'admin'} : [])};
  };
}
const make = (dataDir, made, secret = 's'.repeat(48)) => createApp({sessionSecret: secret, controlUrl: 'https://control', dataDir, apps: {}}, {clientFactory: factory(made)});

integration('"Keep me signed in" survives a Dashboard restart with the same Control session; sign-out forgets it', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'remember-')); t.after(() => rm(dataDir, {recursive: true, force: true}));
  const made = [];
  const browser = request.agent(make(dataDir, made));
  const res = await browser.post('/api/auth/login').send({username: 'alice', password: 'pw', remember: true}).expect(200);
  const cookie = res.headers['set-cookie'].join(';');
  const expires = Date.parse(/expires=([^;]+)/i.exec(cookie)[1]);
  assert.ok(expires - Date.now() > 6.9 * 86400000, 'a 7-day cookie');
  const file = await readFile(join(dataDir, 'remembered-sessions.json'), 'utf8');
  assert.equal(file.includes('control-session-1'), false, 'stored encrypted');

  // The Dashboard restarts (an update): same data folder, same secret, same browser cookie.
  const restarted = make(dataDir, made);
  const again = request.agent(restarted);
  again.jar.setCookies(browser.jar.getCookies({path: '/', domain: '127.0.0.1', secure: false, script: false}).toValueString().split('; '));
  assert.equal((await again.get('/api/auth/me').expect(200)).body.username, 'alice');
  assert.deepEqual(made.at(-1), [['icp', 'control-session-1']], 'the saved Control session is reused');

  // A different session secret cannot read it.
  const other = request.agent(make(dataDir, made, 'z'.repeat(48)));
  other.jar.setCookies(browser.jar.getCookies({path: '/', domain: '127.0.0.1', secure: false, script: false}).toValueString().split('; '));
  await other.get('/api/auth/me').expect(401);

  // Signing out forgets it, including after the next restart.
  await again.post('/api/auth/logout').expect(200);
  const third = request.agent(make(dataDir, made));
  third.jar.setCookies(browser.jar.getCookies({path: '/', domain: '127.0.0.1', secure: false, script: false}).toValueString().split('; '));
  await new Promise((r) => setTimeout(r, 50));
  await third.get('/api/auth/me').expect(401);
});

integration('without "Keep me signed in" a restart signs you out, and the cookie lasts 8 hours', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'remember-')); t.after(() => rm(dataDir, {recursive: true, force: true}));
  const made = [];
  const browser = request.agent(make(dataDir, made));
  const res = await browser.post('/api/auth/login').send({username: 'alice', password: 'pw'}).expect(200);
  const expires = Date.parse(/expires=([^;]+)/i.exec(res.headers['set-cookie'].join(';'))[1]);
  assert.ok(expires - Date.now() < 8.1 * 3600000);
  const again = request.agent(make(dataDir, made));
  again.jar.setCookies(browser.jar.getCookies({path: '/', domain: '127.0.0.1', secure: false, script: false}).toValueString().split('; '));
  await again.get('/api/auth/me').expect(401);
});
