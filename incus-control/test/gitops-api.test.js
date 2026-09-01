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
async function harness({
  backupSecret = 'test-secret', role = 'admin', servers = [{ id: 's1', name: 'tardis-lab' }],
  clientFactory, reconciler, fetchFileFn, commitAndPushFileFn, fetchRepoFn, fetchPreviousFileVersionFn, deleteFileFn,
} = {}) {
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
    ...(fetchFileFn ? { fetchFileFn } : {}),
    ...(commitAndPushFileFn ? { commitAndPushFileFn } : {}),
    ...(fetchRepoFn ? { fetchRepoFn } : {}),
    ...(fetchPreviousFileVersionFn ? { fetchPreviousFileVersionFn } : {}),
    ...(deleteFileFn ? { deleteFileFn } : {}),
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
  assert.deepEqual(await gitopsStore.getManaged('s1'), { instances: ['web'], profiles: [], networks: [], storagePools: [] });
});

test('approve on delete_instance unmarks the resource as managed', async () => {
  const clientFactory = async () => ({ getInstance: async () => ({ status: 'Stopped' }), deleteInstance: async () => {} });
  const { app, gitopsStore } = await harness({ clientFactory });
  await gitopsStore.markManaged('s1', 'instances', 'web');
  await gitopsStore.recordDrift('s1', [{ kind: 'delete_instance', resourceName: 'web', instance: 'web', description: 'Delete instance "web"' }]);
  const [item] = await gitopsStore.listDrift();
  const res = await request(app).post(`/api/gitops/drift/${item.id}/approve`);
  assert.equal(res.status, 200);
  assert.deepEqual(await gitopsStore.getManaged('s1'), { instances: [], profiles: [], networks: [], storagePools: [] });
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
  assert.deepEqual(await gitopsStore.getManaged('s1'), { instances: [], profiles: [], networks: [], storagePools: [] });
});

test('approve on create_network/create_storage_pool marks the resource managed under the right bucket', async () => {
  const clientFactory = async () => ({ createNetwork: async () => {}, createStoragePool: async () => {} });
  const { app, gitopsStore } = await harness({ clientFactory });
  await gitopsStore.recordDrift('s1', [
    { kind: 'create_network', resourceName: 'lab-bridge', spec: { type: 'bridge', name: 'lab-bridge', values: {} }, perMember: [], description: 'Create bridge network "lab-bridge"' },
    { kind: 'create_storage_pool', resourceName: 'fast-pool', spec: { driver: 'dir', name: 'fast-pool', values: {} }, perMember: [], description: 'Create dir storage pool "fast-pool"' },
  ]);
  const [netItem, poolItem] = await gitopsStore.listDrift();
  assert.equal((await request(app).post(`/api/gitops/drift/${netItem.id}/approve`)).status, 201);
  assert.equal((await request(app).post(`/api/gitops/drift/${poolItem.id}/approve`)).status, 201);
  assert.deepEqual(await gitopsStore.getManaged('s1'), { instances: [], profiles: [], networks: ['lab-bridge'], storagePools: ['fast-pool'] });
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

const validInstanceYaml = 'name: web\ntype: container\nimage: ubuntu/24.04\n';

test('GET file is admin-gated, validates kind/name, and requires GitOps to be configured', async () => {
  const { app, gitopsStore } = await harness();
  assert.equal((await request(app).get('/api/gitops/config/s1/file?kind=instance&name=web')).status, 400); // not configured yet
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  assert.equal((await request(app).get('/api/gitops/config/s1/file?kind=bogus&name=web')).status, 400);
  assert.equal((await request(app).get('/api/gitops/config/s1/file?kind=instance&name=..%2Fevil')).status, 400);

  const { app: viewerApp } = await harness({ role: 'viewer' });
  assert.equal((await request(viewerApp).get('/api/gitops/config/s1/file?kind=instance&name=web')).status, 403);
});

test('GET file accepts "network" and "storage-pool" kinds, resolved into their own subdirectories', async () => {
  let capturedArgs;
  const fetchFileFn = async (args) => { capturedArgs = args; return 'name: lab-bridge\n'; };
  const { app, gitopsStore } = await harness({ fetchFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  const res = await request(app).get('/api/gitops/config/s1/file?kind=network&name=lab-bridge');
  assert.equal(res.status, 200);
  assert.equal(capturedArgs.relPath, 'servers/tardis-lab/networks/lab-bridge.yaml');

  const res2 = await request(app).get('/api/gitops/config/s1/file?kind=storage-pool&name=fast-pool');
  assert.equal(res2.status, 200);
  assert.equal(capturedArgs.relPath, 'servers/tardis-lab/storage-pools/fast-pool.yaml');
});

test('GET file returns exists:false and empty content for a name with no file yet', async () => {
  const fetchFileFn = async () => null;
  const { app, gitopsStore } = await harness({ fetchFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  const res = await request(app).get('/api/gitops/config/s1/file?kind=instance&name=web');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { path: 'servers/tardis-lab/instances/web.yaml', content: '', exists: false });
});

test('GET file returns the real content and honors a config.path override', async () => {
  let capturedArgs;
  const fetchFileFn = async (args) => { capturedArgs = args; return 'name: web\n'; };
  const { app, gitopsStore } = await harness({ fetchFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', path: 'custom/dir' });
  const res = await request(app).get('/api/gitops/config/s1/file?kind=instance&name=web');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { path: 'custom/dir/instances/web.yaml', content: 'name: web\n', exists: true });
  assert.equal(capturedArgs.relPath, 'custom/dir/instances/web.yaml');
  assert.equal(capturedArgs.url, 'https://example.com/repo.git');
});

test('PUT file is admin-gated and validates kind/name/content before ever touching git', async () => {
  let called = false;
  const commitAndPushFileFn = async () => { called = true; };
  const { app, gitopsStore } = await harness({ commitAndPushFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  assert.equal((await request(app).put('/api/gitops/config/s1/file').send({ kind: 'bogus', name: 'web', content: validInstanceYaml })).status, 400);
  assert.equal((await request(app).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: '../evil', content: validInstanceYaml })).status, 400);
  assert.equal((await request(app).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: '' })).status, 400);
  assert.equal(called, false);

  const { app: viewerApp } = await harness({ role: 'viewer' });
  assert.equal((await request(viewerApp).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: validInstanceYaml })).status, 403);
});

test('PUT file rejects malformed YAML, a spec that fails validation, and a name/content mismatch — before touching git', async () => {
  let called = false;
  const commitAndPushFileFn = async () => { called = true; };
  const { app, gitopsStore } = await harness({ commitAndPushFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });

  const badYaml = await request(app).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: 'name: web\n  bad: [unterminated\n' });
  assert.equal(badYaml.status, 400);

  const missingImage = await request(app).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: 'name: web\ntype: container\n' });
  assert.equal(missingImage.status, 400);

  const mismatch = await request(app).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: 'name: other\ntype: container\nimage: ubuntu/24.04\n' });
  assert.equal(mismatch.status, 400);
  assert.match(mismatch.body.error, /must match/);

  assert.equal(called, false);
});

test('PUT file validates, then pushes via commitAndPushFile with the resolved path and an attributed commit message', async () => {
  let captured;
  const commitAndPushFileFn = async (args) => { captured = args; };
  const { app, gitopsStore } = await harness({ commitAndPushFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', branch: 'dev' });
  const res = await request(app).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: validInstanceYaml });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, path: 'servers/tardis-lab/instances/web.yaml' });
  assert.equal(captured.url, 'https://example.com/repo.git');
  assert.equal(captured.branch, 'dev');
  assert.equal(captured.relPath, 'servers/tardis-lab/instances/web.yaml');
  assert.equal(captured.content, validInstanceYaml);
  assert.match(captured.message, /web.*tardis-lab.*tester/);
});

test('PUT file accepts a valid "network" and "storage-pool" spec, pushed to their own subdirectories', async () => {
  let captured;
  const commitAndPushFileFn = async (args) => { captured = args; };
  const { app, gitopsStore } = await harness({ commitAndPushFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  const netRes = await request(app).put('/api/gitops/config/s1/file').send({ kind: 'network', name: 'lab-bridge', content: 'type: bridge\nname: lab-bridge\n' });
  assert.equal(netRes.status, 200);
  assert.equal(captured.relPath, 'servers/tardis-lab/networks/lab-bridge.yaml');

  const poolRes = await request(app).put('/api/gitops/config/s1/file').send({ kind: 'storage-pool', name: 'fast-pool', content: 'driver: dir\nname: fast-pool\n' });
  assert.equal(poolRes.status, 200);
  assert.equal(captured.relPath, 'servers/tardis-lab/storage-pools/fast-pool.yaml');
});

test('PUT file sets req.jarvisAudit with the real resource/serverId, distinguishable from the generic path-based fallback', async () => {
  const gitopsStore = createGitopsStore(join(await mkdtemp(join(tmpdir(), 'gitops-api-')), 'gitops.json'));
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  let captured;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { userId: 'u1', username: 'tester', role: 'admin' }; next(); });
  // Snapshots req.jarvisAudit at the moment res.json() is called — the route sets it right
  // before responding, exactly like server.js's real audit middleware reads it on res.finish.
  app.use((req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body) => { captured = req.jarvisAudit; return originalJson(body); };
    next();
  });
  app.use(gitopsRoutes({
    getServerStore: () => ({ get: async (id) => (id === 's1' ? { id: 's1', name: 'tardis-lab' } : null) }),
    clientFactory: async () => ({}), getGitopsStore: () => gitopsStore, getGitopsReconciler: () => ({}),
    getBackupSecret: () => 'test-secret', commitAndPushFileFn: async () => {},
  }));
  const res = await request(app).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: validInstanceYaml });
  assert.equal(res.status, 200);
  assert.deepEqual(captured, { type: 'gitops', action: 'gitops.file.update', resource: 'web', serverId: 's1' });
});

test('PUT file surfaces a push-rejected error as 409', async () => {
  const commitAndPushFileFn = async () => { const e = new Error('reload and try again'); e.code = 'push-rejected'; throw e; };
  const { app, gitopsStore } = await harness({ commitAndPushFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  const res = await request(app).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: validInstanceYaml });
  assert.equal(res.status, 409);
});

test('PUT file surfaces a push-auth-failed error as 401', async () => {
  const commitAndPushFileFn = async () => { const e = new Error('needs a token'); e.code = 'push-auth-failed'; throw e; };
  const { app, gitopsStore } = await harness({ commitAndPushFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  const res = await request(app).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: validInstanceYaml });
  assert.equal(res.status, 401);
});

test('PUT file with a configured token but no BACKUP_SECRET is 501, without touching git', async () => {
  const { encryptSecret } = await import('../lib/secretBox.js');
  let called = false;
  const commitAndPushFileFn = async () => { called = true; };
  const { app, gitopsStore } = await harness({ commitAndPushFileFn, backupSecret: 'test-secret' });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', tokenEnc: encryptSecret({ token: 'sk-x' }, 'test-secret') });
  // Re-wrap the same store under a harness with no BACKUP_SECRET configured.
  const { gitopsRoutes } = await import('../routes/gitops.js');
  const express = (await import('express')).default;
  const request2 = (await import('supertest')).default;
  const app2 = express();
  app2.use(express.json());
  app2.use((req, _res, next) => { req.session = { userId: 'u1', username: 'tester', role: 'admin' }; next(); });
  app2.use(gitopsRoutes({
    getServerStore: () => ({ get: async (id) => (id === 's1' ? { id: 's1', name: 'tardis-lab' } : null) }),
    clientFactory: async () => ({}), getGitopsStore: () => gitopsStore, getGitopsReconciler: () => ({}),
    getBackupSecret: () => '', commitAndPushFileFn,
  }));
  const res = await request2(app2).put('/api/gitops/config/s1/file').send({ kind: 'instance', name: 'web', content: validInstanceYaml });
  assert.equal(res.status, 501);
  assert.equal(called, false);
});

test('GET files lists declared instances/profiles by parsing their name: field, honoring config.path', async () => {
  const { mkdtemp: mkdtempFs, writeFile, mkdir } = await import('node:fs/promises');
  const { tmpdir: osTmpdir } = await import('node:os');
  const dir = await mkdtempFs(join(osTmpdir(), 'gitops-files-'));
  await mkdir(join(dir, 'servers/tardis-lab/instances'), { recursive: true });
  await mkdir(join(dir, 'servers/tardis-lab/profiles'), { recursive: true });
  await writeFile(join(dir, 'servers/tardis-lab/instances/web.yaml'), 'name: web\ntype: container\nimage: ubuntu/24.04\n', 'utf8');
  await writeFile(join(dir, 'servers/tardis-lab/instances/broken.yaml'), 'not: [valid\n', 'utf8');
  await writeFile(join(dir, 'servers/tardis-lab/profiles/gpu.yaml'), 'name: gpu\n', 'utf8');
  const fetchRepoFn = async () => ({ dir, cleanup: async () => {} });
  const { app, gitopsStore } = await harness({ fetchRepoFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  const res = await request(app).get('/api/gitops/config/s1/files');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.files.sort((a, b) => a.name.localeCompare(b.name)), [
    { kind: 'profile', name: 'gpu', path: 'servers/tardis-lab/profiles/gpu.yaml' },
    { kind: 'instance', name: 'web', path: 'servers/tardis-lab/instances/web.yaml' },
  ].sort((a, b) => a.name.localeCompare(b.name)));
});

test('POST file/revert is admin-gated and validates kind/name before ever touching git', async () => {
  let called = false;
  const fetchPreviousFileVersionFn = async () => { called = true; return 'name: web\n'; };
  const { app, gitopsStore } = await harness({ fetchPreviousFileVersionFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  assert.equal((await request(app).post('/api/gitops/config/s1/file/revert').send({ kind: 'bogus', name: 'web' })).status, 400);
  assert.equal((await request(app).post('/api/gitops/config/s1/file/revert').send({ kind: 'instance', name: '../evil' })).status, 400);
  assert.equal(called, false);

  const { app: viewerApp } = await harness({ role: 'viewer' });
  assert.equal((await request(viewerApp).post('/api/gitops/config/s1/file/revert').send({ kind: 'instance', name: 'web' })).status, 403);
});

test('POST file/revert fetches the previous version then pushes it via commitAndPushFile with an attributed message', async () => {
  let capturedFetch, capturedPush;
  const fetchPreviousFileVersionFn = async (args) => { capturedFetch = args; return 'name: web\ncpu: "1"\n'; };
  const commitAndPushFileFn = async (args) => { capturedPush = args; };
  const { app, gitopsStore } = await harness({ fetchPreviousFileVersionFn, commitAndPushFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', branch: 'dev' });
  const res = await request(app).post('/api/gitops/config/s1/file/revert').send({ kind: 'instance', name: 'web' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, path: 'servers/tardis-lab/instances/web.yaml' });
  assert.equal(capturedFetch.relPath, 'servers/tardis-lab/instances/web.yaml');
  assert.equal(capturedFetch.branch, 'dev');
  assert.equal(capturedPush.content, 'name: web\ncpu: "1"\n');
  assert.equal(capturedPush.relPath, 'servers/tardis-lab/instances/web.yaml');
  assert.match(capturedPush.message, /revert.*web.*tardis-lab.*tester/);
});

test('POST file/revert sets req.jarvisAudit with the real resource/serverId, distinguishable from gitops.file.update', async () => {
  const gitopsStore = createGitopsStore(join(await mkdtemp(join(tmpdir(), 'gitops-api-')), 'gitops.json'));
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  let captured;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { userId: 'u1', username: 'tester', role: 'admin' }; next(); });
  app.use((req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body) => { captured = req.jarvisAudit; return originalJson(body); };
    next();
  });
  app.use(gitopsRoutes({
    getServerStore: () => ({ get: async (id) => (id === 's1' ? { id: 's1', name: 'tardis-lab' } : null) }),
    clientFactory: async () => ({}), getGitopsStore: () => gitopsStore, getGitopsReconciler: () => ({}),
    getBackupSecret: () => 'test-secret',
    fetchPreviousFileVersionFn: async () => 'name: web\n',
    commitAndPushFileFn: async () => {},
  }));
  const res = await request(app).post('/api/gitops/config/s1/file/revert').send({ kind: 'instance', name: 'web' });
  assert.equal(res.status, 200);
  assert.deepEqual(captured, { type: 'gitops', action: 'gitops.file.revert', resource: 'web', serverId: 's1' });
});

test('POST file/revert surfaces a no-previous-version error as 409 without ever calling commitAndPushFile', async () => {
  let pushCalled = false;
  const fetchPreviousFileVersionFn = async () => { const e = new Error('no earlier version of this file exists in git history'); e.code = 'no-previous-version'; throw e; };
  const commitAndPushFileFn = async () => { pushCalled = true; };
  const { app, gitopsStore } = await harness({ fetchPreviousFileVersionFn, commitAndPushFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  const res = await request(app).post('/api/gitops/config/s1/file/revert').send({ kind: 'instance', name: 'web' });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /no earlier version/);
  assert.equal(pushCalled, false);
});

test('POST file/revert surfaces push-rejected/push-auth-failed as 409/401', async () => {
  const fetchPreviousFileVersionFn = async () => 'name: web\n';
  const rejectedPush = async () => { const e = new Error('reload and try again'); e.code = 'push-rejected'; throw e; };
  const { app: app1, gitopsStore: store1 } = await harness({ fetchPreviousFileVersionFn, commitAndPushFileFn: rejectedPush });
  await store1.setConfig('s1', { url: 'https://example.com/repo.git' });
  assert.equal((await request(app1).post('/api/gitops/config/s1/file/revert').send({ kind: 'instance', name: 'web' })).status, 409);

  const authFailedPush = async () => { const e = new Error('needs a token'); e.code = 'push-auth-failed'; throw e; };
  const { app: app2, gitopsStore: store2 } = await harness({ fetchPreviousFileVersionFn, commitAndPushFileFn: authFailedPush });
  await store2.setConfig('s1', { url: 'https://example.com/repo.git' });
  assert.equal((await request(app2).post('/api/gitops/config/s1/file/revert').send({ kind: 'instance', name: 'web' })).status, 401);
});

test('POST file/revert with a configured token but no BACKUP_SECRET is 501, without touching git', async () => {
  const { encryptSecret } = await import('../lib/secretBox.js');
  let called = false;
  const fetchPreviousFileVersionFn = async () => { called = true; return 'name: web\n'; };
  const { gitopsStore } = await harness({ fetchPreviousFileVersionFn, backupSecret: 'test-secret' });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', tokenEnc: encryptSecret({ token: 'sk-x' }, 'test-secret') });
  const { gitopsRoutes } = await import('../routes/gitops.js');
  const express = (await import('express')).default;
  const request2 = (await import('supertest')).default;
  const app2 = express();
  app2.use(express.json());
  app2.use((req, _res, next) => { req.session = { userId: 'u1', username: 'tester', role: 'admin' }; next(); });
  app2.use(gitopsRoutes({
    getServerStore: () => ({ get: async (id) => (id === 's1' ? { id: 's1', name: 'tardis-lab' } : null) }),
    clientFactory: async () => ({}), getGitopsStore: () => gitopsStore, getGitopsReconciler: () => ({}),
    getBackupSecret: () => '', fetchPreviousFileVersionFn,
  }));
  const res = await request2(app2).post('/api/gitops/config/s1/file/revert').send({ kind: 'instance', name: 'web' });
  assert.equal(res.status, 501);
  assert.equal(called, false);
});

test('DELETE file is admin-gated and validates kind/name before ever touching git', async () => {
  let called = false;
  const deleteFileFn = async () => { called = true; };
  const { app, gitopsStore } = await harness({ deleteFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  assert.equal((await request(app).delete('/api/gitops/config/s1/file?kind=bogus&name=web')).status, 400);
  assert.equal((await request(app).delete('/api/gitops/config/s1/file?kind=network&name=..%2Fevil')).status, 400);
  assert.equal(called, false);

  const { app: viewerApp } = await harness({ role: 'viewer' });
  assert.equal((await request(viewerApp).delete('/api/gitops/config/s1/file?kind=network&name=verify-net')).status, 403);
});

test('DELETE file calls deleteFileFn with the resolved path and an attributed message, sets req.jarvisAudit', async () => {
  const gitopsStore = createGitopsStore(join(await mkdtemp(join(tmpdir(), 'gitops-api-')), 'gitops.json'));
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  let captured;
  let capturedDelete;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { userId: 'u1', username: 'tester', role: 'admin' }; next(); });
  app.use((req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body) => { captured = req.jarvisAudit; return originalJson(body); };
    next();
  });
  app.use(gitopsRoutes({
    getServerStore: () => ({ get: async (id) => (id === 's1' ? { id: 's1', name: 'tardis-lab' } : null) }),
    clientFactory: async () => ({}), getGitopsStore: () => gitopsStore, getGitopsReconciler: () => ({}),
    getBackupSecret: () => 'test-secret',
    deleteFileFn: async (args) => { capturedDelete = args; },
  }));
  const res = await request(app).delete('/api/gitops/config/s1/file?kind=network&name=verify-net');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(capturedDelete.relPath, 'servers/tardis-lab/networks/verify-net.yaml');
  assert.match(capturedDelete.message, /delete.*verify-net.*tardis-lab.*tester/);
  assert.deepEqual(captured, { type: 'gitops', action: 'gitops.file.delete', resource: 'verify-net', serverId: 's1' });
});

test('DELETE file surfaces a file-not-found error as 404', async () => {
  const deleteFileFn = async () => { const e = new Error('this file no longer exists in the repo'); e.code = 'file-not-found'; throw e; };
  const { app, gitopsStore } = await harness({ deleteFileFn });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git' });
  const res = await request(app).delete('/api/gitops/config/s1/file?kind=network&name=verify-net');
  assert.equal(res.status, 404);
});

test('DELETE file surfaces push-rejected/push-auth-failed as 409/401', async () => {
  const rejectedFn = async () => { const e = new Error('reload and try again'); e.code = 'push-rejected'; throw e; };
  const { app: app1, gitopsStore: store1 } = await harness({ deleteFileFn: rejectedFn });
  await store1.setConfig('s1', { url: 'https://example.com/repo.git' });
  assert.equal((await request(app1).delete('/api/gitops/config/s1/file?kind=network&name=verify-net')).status, 409);

  const authFailedFn = async () => { const e = new Error('needs a token'); e.code = 'push-auth-failed'; throw e; };
  const { app: app2, gitopsStore: store2 } = await harness({ deleteFileFn: authFailedFn });
  await store2.setConfig('s1', { url: 'https://example.com/repo.git' });
  assert.equal((await request(app2).delete('/api/gitops/config/s1/file?kind=network&name=verify-net')).status, 401);
});

test('DELETE file with a configured token but no BACKUP_SECRET is 501, without touching git', async () => {
  const { encryptSecret } = await import('../lib/secretBox.js');
  let called = false;
  const deleteFileFn = async () => { called = true; };
  const { gitopsStore } = await harness({ deleteFileFn, backupSecret: 'test-secret' });
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', tokenEnc: encryptSecret({ token: 'sk-x' }, 'test-secret') });
  const app2 = express();
  app2.use(express.json());
  app2.use((req, _res, next) => { req.session = { userId: 'u1', username: 'tester', role: 'admin' }; next(); });
  app2.use(gitopsRoutes({
    getServerStore: () => ({ get: async (id) => (id === 's1' ? { id: 's1', name: 'tardis-lab' } : null) }),
    clientFactory: async () => ({}), getGitopsStore: () => gitopsStore, getGitopsReconciler: () => ({}),
    getBackupSecret: () => '', deleteFileFn,
  }));
  const res = await request(app2).delete('/api/gitops/config/s1/file?kind=network&name=verify-net');
  assert.equal(res.status, 501);
  assert.equal(called, false);
});
