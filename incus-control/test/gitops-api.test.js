import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { gitopsRoutes } from '../routes/gitops.js';
import { createGitopsStore } from '../lib/gitopsStore.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Standalone harness (no server.js wiring needed yet) — mirrors
// test/assistant-config-api.test.js's session-role middleware style: a plain synchronous
// middleware sets req.session = { username: 'tester', role } directly on each request.
async function harness({ backupSecret = 'test-secret', role = 'admin', servers = [{ id: 's1', name: 'tardis-lab' }], clientFactory, reconciler } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'gitops-api-'));
  const gitopsStore = createGitopsStore(join(dir, 'gitops.json'));
  const getServerStore = () => ({
    get: async (id) => servers.find((s) => s.id === id) || null,
    list: async () => servers,
  });
  const fakeClientFactory = clientFactory || (async () => ({}));
  const fakeReconciler = reconciler || { syncNow: async () => gitopsStore.listDrift() };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { userId: 'u1', username: 'tester', role }; next(); });
  app.use(gitopsRoutes({
    getServerStore, clientFactory: fakeClientFactory,
    getGitopsStore: () => gitopsStore, getGitopsReconciler: () => fakeReconciler,
    getBackupSecret: () => backupSecret,
  }));
  return { app, gitopsStore };
}

test('GET config for an unconfigured server returns null; non-admin is 403', async () => {
  const { app } = await harness();
  const res = await request(app).get('/api/gitops/config/s1');
  assert.equal(res.status, 200);
  assert.equal(res.body.config, null);

  const { app: appViewer } = await harness({ role: 'viewer' });
  assert.equal((await request(appViewer).get('/api/gitops/config/s1')).status, 403);
});

test('PUT config sets fields, defaults intervalMinutes, encrypts a given token and never returns it', async () => {
  const { app } = await harness();
  const res = await request(app).put('/api/gitops/config/s1').send({ url: 'https://example.com/repo.git', branch: 'main', enabled: true, token: 'sk-secret' });
  assert.equal(res.status, 200);
  assert.equal(res.body.config.url, 'https://example.com/repo.git');
  assert.equal(res.body.config.enabled, true);
  assert.equal(res.body.config.tokenConfigured, true);
  assert.equal('tokenEnc' in res.body.config, false);
  assert.equal(JSON.stringify(res.body).includes('sk-secret'), false);
});

test('PUT config rejects a non-positive intervalMinutes', async () => {
  const { app } = await harness();
  const res = await request(app).put('/api/gitops/config/s1').send({ intervalMinutes: 0 });
  assert.equal(res.status, 400);
});

test('PUT config with a token but no BACKUP_SECRET is 501', async () => {
  const { app } = await harness({ backupSecret: '' });
  const res = await request(app).put('/api/gitops/config/s1').send({ url: 'https://x', token: 'sk-secret' });
  assert.equal(res.status, 501);
});

test('PUT config omitting token on a later save preserves the previously stored one', async () => {
  const { app, gitopsStore } = await harness();
  await request(app).put('/api/gitops/config/s1').send({ url: 'https://x', token: 'sk-secret' });
  await request(app).put('/api/gitops/config/s1').send({ branch: 'dev' }); // no token this time
  const raw = await gitopsStore.getConfigRaw('s1');
  assert.ok(raw.tokenEnc); // untouched, still present
  assert.equal(raw.branch, 'dev');
});

test('POST sync-now calls the reconciler and returns fresh drift; 404 for an unknown server; operator required', async () => {
  const calls = [];
  const reconciler = { syncNow: async (id) => { calls.push(id); return [{ id: 'd1', kind: 'create_instance' }]; } };
  const { app } = await harness({ reconciler });
  const res = await request(app).post('/api/gitops/config/s1/sync-now');
  assert.equal(res.status, 200);
  assert.deepEqual(calls, ['s1']);
  assert.equal(res.body.drift.length, 1);

  const missing = await request(app).post('/api/gitops/config/unknown/sync-now');
  assert.equal(missing.status, 404);

  const { app: viewerApp } = await harness({ role: 'viewer' });
  assert.equal((await request(viewerApp).post('/api/gitops/config/s1/sync-now')).status, 403);
});

test('GET drift lists all current items, readable by any authenticated role', async () => {
  const { app, gitopsStore } = await harness({ role: 'viewer' });
  await gitopsStore.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web' }]);
  const res = await request(app).get('/api/gitops/drift');
  assert.equal(res.status, 200);
  assert.equal(res.body.drift.length, 1);
});

test('approve executes the drift item via executeApprovedAction, consumes it, and marks the resource managed', async () => {
  const createCalls = [];
  const clientFactory = async () => ({ createInstance: async (spec, target) => createCalls.push({ spec, target }) });
  const { app, gitopsStore } = await harness({ clientFactory });
  await gitopsStore.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web', spec: { name: 'web', type: 'container' }, description: 'Create container "web"' }]);
  const [item] = await gitopsStore.listDrift();
  const res = await request(app).post(`/api/gitops/drift/${item.id}/approve`);
  assert.equal(res.status, 201);
  assert.equal(createCalls.length, 1);
  assert.deepEqual(await gitopsStore.listDrift(), []); // consumed
  assert.deepEqual(await gitopsStore.getManaged('s1'), { instances: ['web'], profiles: [] });
});

test('approve on delete_instance unmarks the resource as managed', async () => {
  const clientFactory = async () => ({ getInstance: async () => ({ status: 'Stopped' }), deleteInstance: async () => {} });
  const { app, gitopsStore } = await harness({ clientFactory });
  await gitopsStore.markManaged('s1', 'instances', 'web');
  await gitopsStore.recordDrift('s1', [{ kind: 'delete_instance', resourceName: 'web', instance: 'web', description: 'Delete instance "web"' }]);
  const [item] = await gitopsStore.listDrift();
  const res = await request(app).post(`/api/gitops/drift/${item.id}/approve`);
  assert.equal(res.status, 200);
  assert.deepEqual(await gitopsStore.getManaged('s1'), { instances: [], profiles: [] });
});

test('approve returns 404 for an unknown/already-resolved drift id; 400 for a not-actionable item', async () => {
  const { app, gitopsStore } = await harness();
  const missing = await request(app).post('/api/gitops/drift/nonexistent/approve');
  assert.equal(missing.status, 404);

  await gitopsStore.recordDrift('s1', [{ kind: 'profile_changed', resourceName: 'gpu', status: 'not-actionable' }]);
  const [item] = await gitopsStore.listDrift();
  const res = await request(app).post(`/api/gitops/drift/${item.id}/approve`);
  assert.equal(res.status, 400);
});

test('approve leaves the drift item pending (not consumed) when execution throws, so it can be retried', async () => {
  const clientFactory = async () => ({ createInstance: async () => { throw Object.assign(new Error('upstream Incus request timed out before response headers'), { statusCode: 502, expose: true }); } });
  const { app, gitopsStore } = await harness({ clientFactory });
  await gitopsStore.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web', spec: { name: 'web', type: 'container' }, description: 'Create container "web"' }]);
  const [item] = await gitopsStore.listDrift();
  const res = await request(app).post(`/api/gitops/drift/${item.id}/approve`);
  assert.equal(res.status, 502);
  const remaining = await gitopsStore.listDrift();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, item.id);
  assert.deepEqual(await gitopsStore.getManaged('s1'), { instances: [], profiles: [] });
});

test('approve is operator-gated', async () => {
  const { app, gitopsStore } = await harness({ role: 'viewer' });
  await gitopsStore.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web', spec: { name: 'web' } }]);
  const [item] = await gitopsStore.listDrift();
  const res = await request(app).post(`/api/gitops/drift/${item.id}/approve`);
  assert.equal(res.status, 403);
});

test('reject consumes the item without executing anything; 404 if already resolved; operator-gated', async () => {
  const clientFactory = async () => ({ createInstance: async () => { throw new Error('must not be called'); } });
  const { app, gitopsStore } = await harness({ clientFactory });
  await gitopsStore.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web', spec: { name: 'web' } }]);
  const [item] = await gitopsStore.listDrift();
  const res = await request(app).post(`/api/gitops/drift/${item.id}/reject`);
  assert.equal(res.status, 200);
  assert.deepEqual(await gitopsStore.listDrift(), []);
  assert.equal((await request(app).post(`/api/gitops/drift/${item.id}/reject`)).status, 404);

  const { app: viewerApp } = await harness({ role: 'viewer' });
  assert.equal((await request(viewerApp).post('/api/gitops/drift/anything/reject')).status, 403);
});
