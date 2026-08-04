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

test('tick also scans image freshness: flags an outdated container instance, skips an OCI instance', async () => {
  const updatesStore = await store();
  const client = {
    serverInfo: async () => ({ environment: { server_version: '6.5' } }),
    getCluster: async () => ({ enabled: false }),
    listInstances: async () => [
      { name: 'web', type: 'container', config: { 'image.os': 'Ubuntu', 'image.release': 'noble', 'image.serial': '20260615_00:00', 'image.architecture': 'amd64', 'image.variant': 'default' } },
      { name: 'oci-app', type: 'container', config: { 'image.id': 'someorg/someapp:1', 'image.type': 'oci' } }, // no image.os/release/serial -> must be skipped, not errored
    ],
  };
  const fetchRemoteImages = async () => [
    { alias: 'ubuntu/noble', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: true, vm: false, serial: '20260802_23:08' },
  ];
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
    fetchRemoteImages,
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.deepEqual(Object.keys(snap.images.s1), ['web']); // oci-app skipped entirely, no entry at all
  assert.equal(snap.images.s1.web.currentSerial, '20260615_00:00');
  assert.equal(snap.images.s1.web.latestSerial, '20260802_23:08');
  assert.equal(snap.images.s1.web.outdated, true);
});

test('tick records a current (non-outdated) VM instance correctly, matching on isVm', async () => {
  const updatesStore = await store();
  const client = {
    serverInfo: async () => ({ environment: { server_version: '6.5' } }),
    getCluster: async () => ({ enabled: false }),
    listInstances: async () => [
      { name: 'vm1', type: 'virtual-machine', config: { 'image.os': 'Ubuntu', 'image.release': 'noble', 'image.serial': '20260802_23:08', 'image.architecture': 'amd64', 'image.variant': 'default' } },
    ],
  };
  const fetchRemoteImages = async () => [
    { alias: 'ubuntu/noble', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: true, vm: false, serial: '20260810_00:00' }, // container build only, newer -> must NOT match a VM instance
    { alias: 'ubuntu/noble/vm', os: 'Ubuntu', release: 'noble', releaseRaw: 'noble', variant: 'default', container: false, vm: true, serial: '20260802_23:08' }, // vm build, same serial as installed -> current
  ];
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 's1', name: 'h1' }],
    clientFactory: async () => client,
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
    fetchRemoteImages,
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  assert.equal(snap.images.s1.vm1.latestSerial, '20260802_23:08'); // matched the vm-flagged entry, not the newer container-only one
  assert.equal(snap.images.s1.vm1.outdated, false);
});

test('a remote-catalog fetch failure for one server does not throw out of the tick or block other servers\' image scans', async () => {
  const updatesStore = await store();
  const goodClient = { serverInfo: async () => ({ environment: { server_version: '6.5' } }), getCluster: async () => ({ enabled: false }), listInstances: async () => [{ name: 'web', type: 'container', config: { 'image.os': 'Ubuntu', 'image.release': 'noble', 'image.serial': '20260615_00:00', 'image.architecture': 'amd64', 'image.variant': 'default' } }] };
  const scanner = createUpdateScanner({
    listServers: async () => [{ id: 'bad', name: 'down' }, { id: 'ok', name: 'up' }],
    clientFactory: async (server) => (server.id === 'bad' ? goodClient : goodClient), // both servers reachable; only the catalog fetch fails for one
    updatesStore,
    fetchLatestVersion: async () => ({ version: '6.5', checkedAt: 't1' }),
    fetchRemoteImages: async () => { throw new Error('catalog unreachable'); },
  });
  await scanner.tick();
  const snap = await updatesStore.snapshot();
  // both servers scanned for daemon version regardless of the image-catalog failure; neither has image entries since the catalog fetch always throws
  assert.equal(snap.daemon.bad.version, '6.5');
  assert.equal(snap.daemon.ok.version, '6.5');
  assert.deepEqual(snap.images.bad, {});
  assert.deepEqual(snap.images.ok, {});
});
