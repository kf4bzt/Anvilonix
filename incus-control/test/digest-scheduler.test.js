import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAlertStore } from '../lib/alertStore.js';
import { createDigestScheduler } from '../lib/digestScheduler.js';

function fakeClient() {
  return {
    listInstances: async () => [{ name: 'a', status: 'Running', type: 'container', config: {}, state: {} }],
    getResources: async () => ({ cpu: { total: 4 }, memory: { used: 1, total: 8 } }),
    listStoragePools: async () => [],
    storagePoolResources: async () => ({}),
    listSnapshots: async () => [],
  };
}

async function alertStore() {
  const dir = await mkdtemp(join(tmpdir(), 'digest-'));
  return createAlertStore(join(dir, 'alerts.json'));
}

function scheduler({ store, post, clock = () => Date.parse('2026-08-19T00:00:00Z') } = {}) {
  return createDigestScheduler({
    getServerStore: () => ({ list: async () => [{ id: 's1', name: 'h1' }] }),
    clientFactory: async () => fakeClient(),
    getUpdatesStore: () => ({ snapshot: async () => ({ guestUpdates: {}, daemon: {} }) }),
    getAlertStore: () => store,
    post: post || (async () => {}),
    clock,
  });
}

test('tick is a no-op when the digest is disabled, even with a webhook configured', async () => {
  const store = await alertStore();
  await store.updateConfig({ webhook: { url: 'https://x', flavor: 'generic' } });
  let posted = false;
  const s = scheduler({ store, post: async () => { posted = true; } });
  await s.tick();
  assert.equal(posted, false);
  assert.equal((await store.getDigestState()).lastRunAt, null);
});

test('tick is a no-op when enabled but no webhook is configured', async () => {
  const store = await alertStore();
  await store.updateConfig({ digest: { enabled: true, intervalHours: 24 } });
  let posted = false;
  const s = scheduler({ store, post: async () => { posted = true; } });
  await s.tick();
  assert.equal(posted, false);
});

test('tick sends on the first check (lastRunAt is null) once enabled with a webhook', async () => {
  const store = await alertStore();
  await store.updateConfig({ webhook: { url: 'https://x', flavor: 'generic' }, digest: { enabled: true, intervalHours: 24 } });
  const posted = [];
  const s = scheduler({ store, post: async (webhook, digest) => { posted.push({ webhook, digest }); } });
  await s.tick();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].digest.servers, 1);
  assert.equal(posted[0].digest.instances, 1);
  const state = await store.getDigestState();
  assert.equal(state.lastOk, true);
  assert.equal(state.lastRunAt, '2026-08-19T00:00:00.000Z');
});

test('tick does not resend before intervalHours has elapsed', async () => {
  const store = await alertStore();
  await store.updateConfig({ webhook: { url: 'https://x', flavor: 'generic' }, digest: { enabled: true, intervalHours: 24 } });
  let calls = 0;
  let now = Date.parse('2026-08-19T00:00:00Z');
  const s = scheduler({ store, post: async () => { calls += 1; }, clock: () => now });
  await s.tick();
  assert.equal(calls, 1);
  now = Date.parse('2026-08-19T05:00:00Z'); // only 5h later, interval is 24h
  await s.tick();
  assert.equal(calls, 1); // not due yet
});

test('tick sends again once intervalHours has elapsed', async () => {
  const store = await alertStore();
  await store.updateConfig({ webhook: { url: 'https://x', flavor: 'generic' }, digest: { enabled: true, intervalHours: 24 } });
  let calls = 0;
  let now = Date.parse('2026-08-19T00:00:00Z');
  const s = scheduler({ store, post: async () => { calls += 1; }, clock: () => now });
  await s.tick();
  assert.equal(calls, 1);
  now = Date.parse('2026-08-20T01:00:00Z'); // 25h later
  await s.tick();
  assert.equal(calls, 2);
});

test('sendNow bypasses the due-check and sends immediately even right after a previous run', async () => {
  const store = await alertStore();
  await store.updateConfig({ webhook: { url: 'https://x', flavor: 'generic' }, digest: { enabled: true, intervalHours: 24 } });
  let calls = 0;
  const s = scheduler({ store, post: async () => { calls += 1; } });
  await s.tick();
  assert.equal(calls, 1);
  await s.sendNow();
  assert.equal(calls, 2);
});

test('sendNow throws and never calls post when no webhook is configured, without recording a run', async () => {
  const store = await alertStore();
  let calls = 0;
  const s = scheduler({ store, post: async () => { calls += 1; } });
  await assert.rejects(() => s.sendNow(), /no webhook configured/);
  assert.equal(calls, 0);
  assert.equal((await store.getDigestState()).lastRunAt, null);
});

test('a failing webhook post is recorded as a failed run and rethrown by sendNow, without crashing tick', async () => {
  const store = await alertStore();
  await store.updateConfig({ webhook: { url: 'https://x', flavor: 'generic' }, digest: { enabled: true, intervalHours: 24 } });
  const s = scheduler({ store, post: async () => { throw new Error('webhook responded 500'); } });
  await assert.rejects(() => s.sendNow(), /webhook responded 500/);
  const state = await store.getDigestState();
  assert.equal(state.lastOk, false);
  assert.equal(state.lastError, 'webhook responded 500');

  // tick() must swallow the same failure rather than throwing out of the interval loop.
  await assert.doesNotReject(() => s.tick());
});

test('digest totals reflect an unreachable server contributing nothing, matching the overview route', async () => {
  const store = await alertStore();
  await store.updateConfig({ webhook: { url: 'https://x', flavor: 'generic' }, digest: { enabled: true, intervalHours: 24 } });
  const posted = [];
  const s = createDigestScheduler({
    getServerStore: () => ({ list: async () => [{ id: 'good', name: 'up' }, { id: 'bad', name: 'down' }] }),
    clientFactory: async (server) => { if (server.id === 'bad') throw new Error('unreachable'); return fakeClient(); },
    getUpdatesStore: () => ({ snapshot: async () => ({ guestUpdates: {}, daemon: {} }) }),
    getAlertStore: () => store,
    post: async (webhook, digest) => posted.push(digest),
    clock: () => Date.parse('2026-08-19T00:00:00Z'),
  });
  await s.tick();
  assert.equal(posted[0].servers, 2); // both servers counted...
  assert.equal(posted[0].instances, 1); // ...but only the reachable one contributes instances
});
