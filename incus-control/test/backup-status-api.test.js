import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('GET /api/backup-status is {reachable:false} when Anvilonix is not configured (no url/token)', async (t) => {
  const { app } = await makeApp({});
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/backup-status');
  assert.equal(res.status, 200);
  assert.equal(res.body.reachable, false);
  assert.deepEqual(res.body.resources, []);
});

test('GET /api/backup-status is {reachable:false}, not a 500, when Anvilonix is unreachable', async (t) => {
  const { app } = await makeApp({
    anvilonixUrl: 'http://anvilonix:8080', anvilonixStatusToken: 'tok',
    fetchAnvilonixStatus: async () => null,
  });
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/backup-status');
  assert.equal(res.status, 200);
  assert.equal(res.body.reachable, false);
});

// publicUrl is static config (the LAN address a human opens in a browser), never the
// in-cluster ANVILONIX_URL the server itself calls — it must still be present even
// when Anvilonix is unreachable, since that's exactly when someone most wants a link
// to go look directly.
test('GET /api/backup-status includes publicUrl even when Anvilonix is unreachable or unconfigured', async (t) => {
  const { app } = await makeApp({ anvilonixPublicUrl: 'http://192.168.1.159:8080' });
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/backup-status');
  assert.equal(res.body.reachable, false);
  assert.equal(res.body.publicUrl, 'http://192.168.1.159:8080');
});

test('GET /api/backup-status: publicUrl is empty when ANVILONIX_PUBLIC_URL is not set', async (t) => {
  const { app } = await makeApp({});
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/backup-status');
  assert.equal(res.body.publicUrl, '');
});

test('GET /api/backup-status maps each resource to a locally-registered server by apiUrl+fingerprint', async (t) => {
  const { app } = await makeApp({
    anvilonixUrl: 'http://anvilonix:8080', anvilonixStatusToken: 'tok',
    fetchAnvilonixStatus: async () => ({
      sources: [{ id: 'src-1', name: 'Anvilonix Lab', type: 'incus', apiUrl: 'https://192.168.1.136:8443', fingerprint: 'AA:BB' }],
      resources: [{ sourceId: 'src-1', instance: 'web-01', latestBackup: { name: 'backup-1', bytes: 100, createdAt: '2026-09-04T00:00:00Z' }, backupCount: 1, schedule: null, lastRun: null }],
      storage: { bytesUsed: 100, backupCount: 1 },
    }),
  });
  const admin = await loggedInAgent(app);
  const created = (await admin.post('/api/servers').send({ name: 'lab-01', apiUrl: 'https://192.168.1.136:8443', fingerprint: 'AA:BB' })).body;

  const res = await admin.get('/api/backup-status');
  assert.equal(res.status, 200);
  assert.equal(res.body.reachable, true);
  assert.equal(res.body.resources.length, 1);
  assert.equal(res.body.resources[0].sourceName, 'Anvilonix Lab');
  assert.equal(res.body.resources[0].instance, 'web-01');
  assert.equal(res.body.resources[0].serverId, created.id);
  assert.equal(res.body.resources[0].serverName, 'lab-01');
  assert.equal(res.body.storage.bytesUsed, 100);
});
