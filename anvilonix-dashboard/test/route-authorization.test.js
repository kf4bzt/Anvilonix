import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
// Default-deny regression: every route declared in the workspace routers must refuse an
// unauthenticated caller (401) and a read-only Control role (403). The route list is read
// from the source so a newly added route is covered without editing this test.
const MOUNTS = {'lib/native.js': '/api/workspace', 'lib/consoleGateway.js': '/api/workspace', 'lib/logFollowGateway.js': '/api/workspace', 'lib/graphicalGateway.js': '/api/workspace', 'lib/protection.js': '/api/workspace/protection', 'lib/identity.js': '/api/workspace/identity', 'lib/gateway.js': '/api/workspace/gateway', 'lib/restoreDrills.js': '/api/workspace/drills', 'lib/assistant.js': '/api/workspace/assistant'};
function declared() {
  const out = [];
  for (const [file, prefix] of Object.entries(MOUNTS)) {
    for (const line of readFileSync(new URL('../' + file, import.meta.url), 'utf8').split('\n')) {
      const m = line.match(/\brouter\.(get|post|put|patch|delete)\(\s*([^,]*?)\s*,/);
      if (!m) continue;
      for (const lit of m[2].matchAll(/['`](\/[^'`]*)['`]/g)) out.push([m[1].toUpperCase(), prefix + lit[1].replace(/\$\{[^}]*\}/g, 'x').replace(/:[A-Za-z]+/g, 'x')]);
    }
  }
  return out;
}
integration('every declared workspace route is refused for anonymous and read-only callers', async t => {
  const routes = declared();
  assert.ok(routes.length >= 100, `expected the full route list, found ${routes.length}`);
  const dataDir = await mkdtemp(join(tmpdir(), 'route-auth-'));t.after(() => rm(dataDir, {recursive: true, force: true}));
  let role = 'viewer';const calls = [];
  const control = {login: async () => ({username: 'sam', role}), request: async (p, o = {}) => { calls.push(`${o.method || 'GET'} ${p}`); return p === '/api/me' ? {username: 'sam', role} : []; }};
  const app = createApp({sessionSecret: 'r'.repeat(48), controlUrl: 'https://control.test', dataDir, apps: {}}, {clientFactory: () => control});
  await app.locals.native.ready;
  const agent = request.agent(app);
  for (const [method, path] of routes) { const r = await request(app)[method.toLowerCase()](path).send({}); assert.equal(r.status, 401, `${method} ${path} unauthenticated`); }
  await agent.post('/api/auth/login').send({username: 'sam', password: 'pw'}).expect(200);
  const before = calls.length;
  for (const [method, path] of routes) { const r = await agent[method.toLowerCase()](path).send({}); assert.equal(r.status, 403, `${method} ${path} as viewer`); }
  assert.deepEqual(calls.slice(before).filter(c => c !== 'GET /api/me'), [], 'a read-only caller reached Control beyond the identity check');
});
