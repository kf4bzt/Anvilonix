import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUpdatesStore } from '../lib/updatesStore.js';
import { createUpdateScanner } from '../lib/updateScanner.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'updscan-'));
  return createUpdatesStore(join(dir, 'updates.json'));
}

test('tick records a standalone server\'s version and outdated flag', async () => {
  const updatesStore = await store();
  const client = { serverInfo: async () => ({ environment: { server_version: '6.3' } }), getCluster: async () => ({ enabled: false }) };
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.equal(snap.latestIncusVersion.version, '6.5');
  assert.equal(snap.daemon.s1.version, '6.3');
  assert.equal(snap.daemon.s1.outdated, true);
  assert.equal(snap.daemon.s1.mismatched, false);
  assert.deepEqual(snap.daemon.s1.members, {});
});

test('tick records per-member versions and flags a mismatch on a clustered server', async () => {
  const updatesStore = await store();
  const client = {
    serverInfo: async (target) => ({ environment: { server_version: target === 'b' ? '6.2' : '6.3' } }),
    getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'a' }, { server_name: 'b' }],
  };
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.3', checkedAt: 't1' }),
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.deepEqual(snap.daemon.s1.members, { a: '6.3', b: '6.2' });
  assert.equal(snap.daemon.s1.mismatched, true);
});

test('an unreachable server is recorded without throwing and without blocking other servers', async () => {
  const updatesStore = await store();
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 'bad', name: 'down' }, { id: 'ok', name: 'up' }],
    clientFactory: async (server) => {
      if (server.id === 'bad') throw new Error('unreachable');
      return { serverInfo: async () => ({ environment: { server_version: '6.5' } }), getCluster: async () => ({ enabled: false }) };
    },
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.equal(snap.daemon.bad.version, '');
  assert.equal(snap.daemon.bad.outdated, false);
  assert.equal(snap.daemon.ok.version, '6.5');
});

test('a failed GitHub fetch keeps the prior cached latest version', async () => {
  const updatesStore = await store();
  await updatesStore.saveLatestVersion({ version: '6.5', checkedAt: 't0' });
  const scanner = createUpdateScanner({
    listServers: async () => [],
    clientFactory: async () => ({}),
    updatesStore,
    fetchLatestVersion: async () => null, // simulated outage
  });
  await scanner.tick();
  assert.equal((await updatesStore.snapshot()).latestIncusVersion.version, '6.5');
});
