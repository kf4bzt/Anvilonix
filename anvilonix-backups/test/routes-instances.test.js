import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

async function withApp(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'anv-inst-route-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({
    sourcesPath: join(dir, 'sources.json'),
    storageRoot: join(dir, 'storage'),
    anvilonixSecret: 'test-anvilonix-secret',
    ...extra,
  });
  return app;
}

test('GET /api/instances aggregates instances across all registered sources, tagged by source', async (t) => {
  const app = await withApp(t, {
    incusClientFactory: () => ({
      listInstances: async () => [
        { name: 'web-01', type: 'container', status: 'Running', location: 'none' },
        { name: 'db-01', type: 'virtual-machine', status: 'Stopped', location: 'none' },
      ],
    }),
    dockerClientFactory: () => ({
      listContainers: async () => [{ Names: ['/app-01'], State: 'running', Image: 'nginx:latest' }],
    }),
  });
  const agent = await loggedInAgent(app);
  const incusSrc = (await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' })).body.source;
  const dockerSrc = (await agent.post('/api/sources').send({ name: 'docker-01', type: 'docker', host: '192.168.1.50', port: 2376, ca: 'ca', clientCert: 'c', clientKey: 'k' })).body.source;

  const res = await agent.get('/api/instances');
  assert.equal(res.status, 200);
  assert.equal(res.body.sources.length, 2);

  const incusEntry = res.body.sources.find((s) => s.sourceId === incusSrc.id);
  assert.equal(incusEntry.sourceName, 'lab-01');
  assert.equal(incusEntry.sourceType, 'incus');
  assert.equal(incusEntry.reachable, true);
  assert.equal(incusEntry.instances.length, 2);
  assert.equal(incusEntry.instances[0].name, 'web-01');
  assert.equal(incusEntry.instances[0].member, '');
  assert.equal(incusEntry.instances[0].protection.attention, true);
  assert.equal(incusEntry.instances[0].protection.lastSuccessAt, '');

  const dockerEntry = res.body.sources.find((s) => s.sourceId === dockerSrc.id);
  assert.equal(dockerEntry.reachable, true);
  assert.equal(dockerEntry.instances[0].name, 'app-01');
  assert.equal(dockerEntry.instances[0].protection.scheduleLabel, '');
});

test('GET /api/instances: one unreachable source never drops the others', async (t) => {
  const app = await withApp(t, {
    incusClientFactory: () => ({ listInstances: async () => { throw Object.assign(new Error('connection refused'), { expose: true }); } }),
    dockerClientFactory: () => ({ listContainers: async () => [{ Names: ['/app-01'], State: 'running', Image: 'nginx' }] }),
  });
  const agent = await loggedInAgent(app);
  await agent.post('/api/sources').send({ name: 'lab-01', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA', clientCert: 'c', clientKey: 'k' });
  await agent.post('/api/sources').send({ name: 'docker-01', type: 'docker', host: '192.168.1.50', port: 2376, ca: 'ca', clientCert: 'c', clientKey: 'k' });

  const res = await agent.get('/api/instances');
  assert.equal(res.status, 200);
  assert.equal(res.body.sources.length, 2);
  const incusEntry = res.body.sources.find((s) => s.sourceType === 'incus');
  assert.equal(incusEntry.reachable, false);
  assert.match(incusEntry.error, /connection refused/);
  assert.deepEqual(incusEntry.instances, []);
  const dockerEntry = res.body.sources.find((s) => s.sourceType === 'docker');
  assert.equal(dockerEntry.reachable, true);
  assert.equal(dockerEntry.instances.length, 1);
});

test('GET /api/instances requires authentication', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-inst-route2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { app } = await makeApp({ sourcesPath: join(dir, 'sources.json'), storageRoot: join(dir, 'storage'), anvilonixSecret: 'x' });
  const supertest = (await import('supertest')).default;
  const res = await supertest(app).get('/api/instances');
  assert.equal(res.status, 401);
});
