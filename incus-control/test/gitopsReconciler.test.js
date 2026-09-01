import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitopsStore } from '../lib/gitopsStore.js';
import { createGitopsReconciler } from '../lib/gitopsReconciler.js';

async function repoWith(files) {
  const dir = await mkdtemp(join(tmpdir(), 'gitops-repo-'));
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(dir, relPath);
    await mkdir(join(full, '..'), { recursive: true });
    await writeFile(full, content, 'utf8');
  }
  return dir;
}

function fakeFetchRepoFn(dir) {
  return async () => ({ dir, cleanup: async () => {} });
}

async function newStore() {
  const dir = await mkdtemp(join(tmpdir(), 'gitops-reconciler-store-'));
  return createGitopsStore(join(dir, 'gitops.json'));
}

const server = { id: 's1', name: 'tardis-lab' };
function serverStoreOf(servers) {
  return { list: async () => servers, get: async (id) => servers.find((s) => s.id === id) || null };
}

test('a declared instance missing live produces a create_instance drift item', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({
    getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore,
    getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo),
  });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'create_instance');
  assert.equal(drift[0].resourceName, 'web');
  assert.equal(drift[0].via, 'gitops');
  assert.equal(drift[0].spec.name, 'web');
});

test('a declared instance already live and matching produces no drift', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [{ name: 'web', config: {} }], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.deepEqual(await gitopsStore.listDrift(), []);
});

test('a declared instance whose cpu/memory differs from live produces an update_instance_config drift item', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\ncpu: "4"\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [{ name: 'web', config: { 'limits.cpu': '2' } }], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'update_instance_config');
  assert.equal(drift[0].intent.cpu, '4');
  assert.deepEqual(drift[0].diff, [{ field: 'cpu', oldValue: '2', newValue: '4' }]);
  assert.match(drift[0].description, /\(cpu\)/);
});

test('a declared instance with multiple changed fields produces a diff entry per changed field, excluding unchanged ones', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\ncpu: "4"\nmemory: "2GiB"\ncloudInitUserData: "#cloud-config\\npackages: [htop]"\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [{ name: 'web', config: { 'limits.cpu': '2', 'limits.memory': '2GiB' } }], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  const fields = drift[0].diff.map((d) => d.field).sort();
  assert.deepEqual(fields, ['cloudInitUserData', 'cpu']);
  assert.equal(drift[0].diff.some((d) => d.field === 'memory'), false);
});

test('a declared instance with an absurd memory value produces a not-actionable validation_error, and does not abort the rest of the sync', async () => {
  const repo = await repoWith({
    'servers/tardis-lab/instances/bad-mem.yaml': 'name: bad-mem\ntype: container\nimage: ubuntu/24.04\nmemory: "1B"\n',
    'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\ncpu: "4"\n',
  });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'bad-mem', config: {} }, { name: 'web', config: { 'limits.cpu': '2' } }],
    listProfiles: async () => [],
  });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 2);
  const badItem = drift.find((d) => d.resourceName === 'bad-mem');
  assert.equal(badItem.kind, 'validation_error');
  assert.equal(badItem.status, 'not-actionable');
  assert.match(badItem.description, /too small/);
  // The second, valid declared instance still got its own correct drift item in the same tick —
  // proves the bad file didn't abort the whole server's sync (the pre-fix behavior).
  const goodItem = drift.find((d) => d.resourceName === 'web');
  assert.equal(goodItem.kind, 'update_instance_config');
  const cfg = await gitopsStore.getConfig('s1');
  assert.equal(cfg.lastOk, true); // whole-server run still recorded as a normal success
});

test('a declared instance with an absurd memory value never reaches pending or gets auto-applied, even with autoApplyInstanceConfig true', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/bad-mem.yaml': 'name: bad-mem\ntype: container\nimage: ubuntu/24.04\nmemory: "1B"\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true, autoApplyInstanceConfig: true });
  let putCalled = false;
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'bad-mem', config: {} }], listProfiles: async () => [],
    putInstance: async () => { putCalled = true; },
  });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.equal(putCalled, false);
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'validation_error');
  assert.equal(drift[0].status, 'not-actionable');
});

test('auto-apply fires and consumes an update_instance_config item when autoApplyInstanceConfig is true', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\ncpu: "4"\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true, autoApplyInstanceConfig: true });
  const putCalls = [];
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'web', config: { 'limits.cpu': '2' } }], listProfiles: async () => [],
    getInstance: async () => ({ config: { 'limits.cpu': '2' }, architecture: 'x86_64', devices: {}, profiles: [] }),
    putInstance: async (name, body) => putCalls.push({ name, body }),
  });
  const appendAudit = [];
  const getOperationalStore = () => ({ appendAudit: async (e) => appendAudit.push(e) });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', getOperationalStore, fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.equal(putCalls.length, 1);
  assert.equal(putCalls[0].name, 'web');
  assert.deepEqual(await gitopsStore.listDrift(), []); // consumed, not left pending
  assert.equal(appendAudit.length, 1);
  assert.equal(appendAudit[0].username, 'gitops-auto-apply');
  assert.equal(appendAudit[0].action, 'instance.config.autoGitOps');
  assert.equal(appendAudit[0].outcome, 'success');
});

test('auto-apply does not fire when autoApplyInstanceConfig is false/absent — item stays pending', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\ncpu: "4"\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true }); // autoApplyInstanceConfig omitted
  let putCalled = false;
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'web', config: { 'limits.cpu': '2' } }], listProfiles: async () => [],
    putInstance: async () => { putCalled = true; },
  });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.equal(putCalled, false);
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].status, 'pending');
});

test('auto-apply never fires for any kind other than update_instance_config, even with autoApplyInstanceConfig true', async () => {
  const repo = await repoWith({
    'servers/tardis-lab/instances/new-web.yaml': 'name: new-web\ntype: container\nimage: ubuntu/24.04\n',
    'servers/tardis-lab/profiles/gpu.yaml': 'name: gpu-profile\n',
    'servers/tardis-lab/networks/lab-bridge.yaml': 'type: bridge\nname: lab-bridge\n',
    'servers/tardis-lab/storage-pools/fast-pool.yaml': 'driver: dir\nname: fast-pool\n',
  });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true, autoApplyInstanceConfig: true });
  await gitopsStore.markManaged('s1', 'instances', 'old-web'); // undeclared -> proposes delete_instance too
  const calls = [];
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'old-web', config: {} }], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [],
    createInstance: async (...args) => calls.push(['createInstance', ...args]),
    createProfile: async (...args) => calls.push(['createProfile', ...args]),
    createNetwork: async (...args) => calls.push(['createNetwork', ...args]),
    createStoragePool: async (...args) => calls.push(['createStoragePool', ...args]),
    deleteInstance: async (...args) => calls.push(['deleteInstance', ...args]),
    getInstance: async () => ({ status: 'Stopped' }),
  });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.deepEqual(calls, []); // nothing was auto-executed
  const drift = await gitopsStore.listDrift();
  const executable = drift.filter((d) => d.status !== 'not-actionable');
  assert.deepEqual(executable.map((d) => d.kind).sort(), ['create_instance', 'create_network', 'create_profile', 'create_storage_pool', 'delete_instance']);
  assert.ok(executable.every((d) => d.status === 'pending')); // none auto-applied — all still await manual approval
});

test('a failed auto-apply leaves the item pending and does not throw out of syncServer/tick', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\ncpu: "4"\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true, autoApplyInstanceConfig: true });
  const clientFactory = async () => ({
    listInstances: async () => [{ name: 'web', config: { 'limits.cpu': '2' } }], listProfiles: async () => [],
    getInstance: async () => { throw new Error('upstream Incus request timed out'); },
  });
  const appendAudit = [];
  const getOperationalStore = () => ({ appendAudit: async (e) => appendAudit.push(e) });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', getOperationalStore, fetchRepoFn: fakeFetchRepoFn(repo) });
  await assert.doesNotReject(() => reconciler.tick());
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].status, 'pending'); // still there, available for manual approval
  assert.equal(appendAudit.length, 1);
  assert.equal(appendAudit[0].outcome, 'failure');
  assert.equal(appendAudit[0].action, 'instance.config.autoGitOps');
});

test('a declared instance whose curated fields exactly match live produces no drift and no diff', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\ncpu: "2"\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [{ name: 'web', config: { 'limits.cpu': '2' } }], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.deepEqual(await gitopsStore.listDrift(), []);
});

test('a managed instance whose file was removed from the repo produces a delete_instance drift item', async () => {
  const repo = await repoWith({}); // no instances declared at all
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  await gitopsStore.markManaged('s1', 'instances', 'web');
  const clientFactory = async () => ({ listInstances: async () => [{ name: 'web', config: {} }], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'delete_instance');
  assert.equal(drift[0].resourceName, 'web');
});

test('an unmanaged live instance with no declared file is NEVER proposed for deletion', async () => {
  const repo = await repoWith({}); // no instances declared
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  // 'web' exists live but was never created via GitOps (never marked managed)
  const clientFactory = async () => ({ listInstances: async () => [{ name: 'web', config: {} }], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.deepEqual(await gitopsStore.listDrift(), []);
});

test('a declared profile missing live produces a create_profile drift item', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/profiles/gpu.yaml': 'name: gpu-profile\ncpu: "4"\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'create_profile');
  assert.equal(drift[0].resourceName, 'gpu-profile');
});

test('a declared profile that already exists live is surfaced as not-actionable profile_changed, never proposed', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/profiles/gpu.yaml': 'name: gpu-profile\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [{ name: 'gpu-profile' }] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'profile_changed');
  assert.equal(drift[0].status, 'not-actionable');
});

test('a declared network missing live produces a create_network drift item', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/networks/lab-bridge.yaml': 'type: bridge\nname: lab-bridge\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'create_network');
  assert.equal(drift[0].resourceName, 'lab-bridge');
  assert.equal(drift[0].via, 'gitops');
  assert.deepEqual(drift[0].perMember, []);
});

test('a declared network that already exists live is surfaced as not-actionable network_changed, never proposed', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/networks/lab-bridge.yaml': 'type: bridge\nname: lab-bridge\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [{ name: 'lab-bridge' }], listStoragePools: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'network_changed');
  assert.equal(drift[0].status, 'not-actionable');
});

test('a server with a pre-existing managed record from before networks/storagePools existed does not crash the sync', async () => {
  // Regression: a real server managed by GitOps before this feature shipped has a managed
  // record shaped {instances, profiles} with no networks/storagePools keys at all (not merely
  // empty arrays) — the reconciler's `for (const name of managed.networks)` loop must not
  // throw on that. markManaged()/getManaged() now backfill missing buckets, but this test
  // writes the old shape straight to disk to bypass that and exercise the real failure mode.
  const repo = await repoWith({ 'servers/tardis-lab/networks/lab-bridge.yaml': 'type: bridge\nname: lab-bridge\n' });
  const storeDir = await mkdtemp(join(tmpdir(), 'gitops-reconciler-store-'));
  const storePath = join(storeDir, 'gitops.json');
  const gitopsStore = createGitopsStore(storePath);
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const raw = JSON.parse(await readFile(storePath, 'utf8'));
  raw.managed = { s1: { instances: ['web'], profiles: [] } }; // old shape, predates networks/storagePools
  await writeFile(storePath, JSON.stringify(raw), 'utf8');
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await assert.doesNotReject(() => reconciler.tick());
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'create_network');
});

test('a managed network whose file was removed from the repo produces a not-actionable network_removed item, never auto-deleted', async () => {
  const repo = await repoWith({}); // no networks declared at all
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  await gitopsStore.markManaged('s1', 'networks', 'lab-bridge');
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [{ name: 'lab-bridge' }], listStoragePools: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'network_removed');
  assert.equal(drift[0].status, 'not-actionable');
});

test('an unmanaged live network with no declared file is NEVER proposed for anything', async () => {
  const repo = await repoWith({});
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [{ name: 'lab-bridge' }], listStoragePools: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.deepEqual(await gitopsStore.listDrift(), []);
});

test('a network spec that fails form validation is not-actionable, not silently skipped', async () => {
  // ovn requires an uplink "network" value — omitting it fails validateNetworkForm.
  const repo = await repoWith({ 'servers/tardis-lab/networks/bad.yaml': 'type: ovn\nname: lab-bridge\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'validation_error');
  assert.equal(drift[0].status, 'not-actionable');
});

test('a clustered server resolves perMember via listClusterMembers() for a declared network', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/networks/lab-bridge.yaml': 'type: macvlan\nname: lab-bridge\nperMember:\n  node1:\n    parent: eth0\n  node2:\n    parent: eth1\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({
    listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [],
    getCluster: async () => ({ enabled: true }), listClusterMembers: async () => [{ server_name: 'node1' }, { server_name: 'node2' }],
  });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'create_network');
  assert.deepEqual(drift[0].perMember, [{ target: 'node1', values: { parent: 'eth0' } }, { target: 'node2', values: { parent: 'eth1' } }]);
});

test('a non-clustered server (getCluster throws) resolves perMember to [] for a declared network', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/networks/lab-bridge.yaml': 'type: bridge\nname: lab-bridge\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({
    listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [],
    getCluster: async () => { throw new Error('not clustered'); },
  });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.deepEqual(drift[0].perMember, []);
});

test('a declared storage pool missing live produces a create_storage_pool drift item', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/storage-pools/fast-pool.yaml': 'driver: dir\nname: fast-pool\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'create_storage_pool');
  assert.equal(drift[0].resourceName, 'fast-pool');
  assert.equal(drift[0].via, 'gitops');
});

test('a declared storage pool that already exists live is surfaced as not-actionable pool_changed, never proposed', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/storage-pools/fast-pool.yaml': 'driver: dir\nname: fast-pool\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [{ name: 'fast-pool' }] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'pool_changed');
  assert.equal(drift[0].status, 'not-actionable');
});

test('a managed storage pool whose file was removed from the repo produces a not-actionable pool_removed item, never auto-deleted', async () => {
  const repo = await repoWith({});
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  await gitopsStore.markManaged('s1', 'storagePools', 'fast-pool');
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [{ name: 'fast-pool' }] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'pool_removed');
  assert.equal(drift[0].status, 'not-actionable');
});

test('an unmanaged live storage pool with no declared file is NEVER proposed for anything', async () => {
  const repo = await repoWith({});
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [{ name: 'fast-pool' }] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.deepEqual(await gitopsStore.listDrift(), []);
});

test('a storage pool spec that fails form validation is not-actionable, not silently skipped', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/storage-pools/bad.yaml': 'driver: zfs\nname: fast-pool\nvalues:\n  size: "not-a-size"\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [], listNetworks: async () => [], listStoragePools: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'validation_error');
  assert.equal(drift[0].status, 'not-actionable');
});

test('malformed YAML produces a not-actionable parse_error item and does not block other files', async () => {
  const repo = await repoWith({
    'servers/tardis-lab/instances/bad.yaml': 'name: web\n  bad: [unterminated\n',
    'servers/tardis-lab/instances/good.yaml': 'name: db\ntype: container\nimage: ubuntu/24.04\n',
  });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 2);
  assert.ok(drift.some((d) => d.kind === 'parse_error' && d.status === 'not-actionable'));
  assert.ok(drift.some((d) => d.kind === 'create_instance' && d.resourceName === 'db'));
});

test('an instance spec that fails validation (e.g. missing image) is not-actionable, not silently skipped', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  const drift = await gitopsStore.listDrift();
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'validation_error');
  assert.equal(drift[0].status, 'not-actionable');
});

test('a repo fetch failure records a failed run and produces no drift, without throwing out of tick()', async () => {
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const fetchRepoFn = async () => { throw new Error('clone failed: repository not found'); };
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn });
  await assert.doesNotReject(() => reconciler.tick());
  assert.deepEqual(await gitopsStore.listDrift(), []);
  const cfg = await gitopsStore.getConfig('s1');
  assert.equal(cfg.lastOk, false);
  assert.match(cfg.lastError, /clone failed/);
});

test('tick() skips a disabled config entirely', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: false });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  await reconciler.tick();
  assert.deepEqual(await gitopsStore.listDrift(), []);
  assert.equal((await gitopsStore.getConfig('s1')).lastRunAt, null);
});

test('tick() does not re-sync a server before its intervalMinutes has elapsed, but does once elapsed', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true, intervalMinutes: 10 });
  let calls = 0;
  const clientFactory = async () => { calls += 1; return { listInstances: async () => [], listProfiles: async () => [] }; };
  let now = Date.parse('2026-08-20T00:00:00Z');
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo), clock: () => now });
  await reconciler.tick();
  assert.equal(calls, 1);
  now = Date.parse('2026-08-20T00:05:00Z'); // only 5 min later
  await reconciler.tick();
  assert.equal(calls, 1); // not due yet
  now = Date.parse('2026-08-20T00:11:00Z'); // 11 min later
  await reconciler.tick();
  assert.equal(calls, 2);
});

test('syncNow bypasses the due-check and returns the fresh drift list', async () => {
  const repo = await repoWith({ 'servers/tardis-lab/instances/web.yaml': 'name: web\ntype: container\nimage: ubuntu/24.04\n' });
  const gitopsStore = await newStore();
  await gitopsStore.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true });
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: fakeFetchRepoFn(repo) });
  const drift = await reconciler.syncNow('s1');
  assert.equal(drift.length, 1);
  assert.equal(drift[0].kind, 'create_instance');
});

test('syncNow throws an exposed 400 when GitOps is not configured/enabled for the server', async () => {
  const gitopsStore = await newStore();
  const clientFactory = async () => ({ listInstances: async () => [], listProfiles: async () => [] });
  const reconciler = createGitopsReconciler({ getServerStore: () => serverStoreOf([server]), clientFactory, gitopsStore, getBackupSecret: () => 'sek', fetchRepoFn: async () => ({ dir: '/tmp', cleanup: async () => {} }) });
  await assert.rejects(() => reconciler.syncNow('s1'), (e) => e.statusCode === 400 && e.expose === true);
});
