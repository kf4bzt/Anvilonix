import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitopsStore, basePathFor } from '../lib/gitopsStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'gitops-store-'));
  return createGitopsStore(join(dir, 'gitops.json'));
}

test('getConfig returns null for an unconfigured server', async () => {
  const s = await store();
  assert.equal(await s.getConfig('s1'), null);
});

test('setConfig creates a config with defaults for omitted fields, strips tokenEnc, reports tokenConfigured', async () => {
  const s = await store();
  const cfg = await s.setConfig('s1', { url: 'https://example.com/repo.git', enabled: true, tokenEnc: { v: 1, iv: 'a', tag: 'b', ct: 'c' } });
  assert.equal(cfg.url, 'https://example.com/repo.git');
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.branch, 'main'); // default
  assert.equal(cfg.autoApplyInstanceConfig, false); // default — opt-in only
  assert.equal('tokenEnc' in cfg, false);
  assert.equal(cfg.tokenConfigured, true);
});

test('a config predating autoApplyInstanceConfig reads back falsy, not throwing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gitops-store-'));
  const path = join(dir, 'gitops.json');
  await writeFile(path, JSON.stringify({ schemaVersion: 1, configs: { s1: { serverId: 's1', url: 'https://x', enabled: true } }, drift: {}, managed: {} }), 'utf8');
  const s = createGitopsStore(path);
  const cfg = await s.getConfig('s1');
  assert.equal(cfg.autoApplyInstanceConfig, undefined);
  assert.ok(!cfg.autoApplyInstanceConfig); // falsy — treated exactly like disabled
});

test('setConfig merges a patch onto an existing config, preserving untouched fields', async () => {
  const s = await store();
  await s.setConfig('s1', { url: 'https://example.com/repo.git', branch: 'main', enabled: true });
  const updated = await s.setConfig('s1', { enabled: false });
  assert.equal(updated.url, 'https://example.com/repo.git'); // preserved
  assert.equal(updated.enabled, false);
});

test('getConfigRaw includes tokenEnc for internal decrypt-and-use; getConfig never does', async () => {
  const s = await store();
  await s.setConfig('s1', { url: 'https://example.com/repo.git', tokenEnc: { v: 1, iv: 'a', tag: 'b', ct: 'c' } });
  const raw = await s.getConfigRaw('s1');
  assert.deepEqual(raw.tokenEnc, { v: 1, iv: 'a', tag: 'b', ct: 'c' });
  const safe = await s.getConfig('s1');
  assert.equal('tokenEnc' in safe, false);
});

test('listConfigsRaw returns every server\'s config, including tokenEnc', async () => {
  const s = await store();
  await s.setConfig('s1', { url: 'https://a' });
  await s.setConfig('s2', { url: 'https://b' });
  const all = await s.listConfigsRaw();
  assert.equal(all.length, 2);
});

test('recordRun updates lastRunAt/lastOk/lastError on an existing config, no-ops for an unconfigured server', async () => {
  const s = await store();
  await s.setConfig('s1', { url: 'https://a' });
  const updated = await s.recordRun('s1', { at: '2026-08-20T00:00:00Z', ok: false, error: 'clone failed' });
  assert.equal(updated.lastRunAt, '2026-08-20T00:00:00Z');
  assert.equal(updated.lastOk, false);
  assert.equal(updated.lastError, 'clone failed');
  const noop = await s.recordRun('unknown-server', { at: 'x', ok: true });
  assert.equal(noop, null);
});

test('recordDrift replaces a server\'s prior drift set, assigns generated ids, defaults status to pending', async () => {
  const s = await store();
  await s.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web', description: 'Create instance "web"' }]);
  const first = await s.listDrift();
  assert.equal(first.length, 1);
  assert.equal(first[0].status, 'pending');
  assert.equal(typeof first[0].id, 'string');

  await s.recordDrift('s1', [{ kind: 'create_profile', resourceName: 'gpu', description: 'Create profile "gpu"' }]);
  const second = await s.listDrift();
  assert.equal(second.length, 1); // previous item replaced, not appended
  assert.equal(second[0].kind, 'create_profile');
});

test('recordDrift preserves id/detectedAt for a resource still drifting the same way (same kind+resourceName), even when other fields change', async () => {
  const s = await store();
  await s.recordDrift('s1', [{ kind: 'update_instance_config', resourceName: 'web', intent: { cpu: '2' }, diff: [{ field: 'cpu', oldValue: '1', newValue: '2' }] }]);
  const [first] = await s.listDrift();
  await new Promise((r) => setTimeout(r, 5));
  await s.recordDrift('s1', [{ kind: 'update_instance_config', resourceName: 'web', intent: { cpu: '4' }, diff: [{ field: 'cpu', oldValue: '1', newValue: '4' }] }]);
  const [second] = await s.listDrift();
  assert.equal(second.id, first.id);
  assert.equal(second.detectedAt, first.detectedAt);
  assert.equal(second.intent.cpu, '4'); // payload itself still updates
});

test('recordDrift drops a resource no longer detected and assigns a fresh id/detectedAt to a genuinely new one, without confusing it for an unrelated existing row', async () => {
  const s = await store();
  await s.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web' }]);
  const [webItem] = await s.listDrift();
  await new Promise((r) => setTimeout(r, 5));
  await s.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'db' }]);
  const [dbItem] = await s.listDrift();
  assert.equal(dbItem.resourceName, 'db');
  assert.notEqual(dbItem.id, webItem.id);
  assert.notEqual(dbItem.detectedAt, webItem.detectedAt);
});

test('recordDrift for one server never disturbs another server\'s drift items', async () => {
  const s = await store();
  await s.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web' }]);
  await s.recordDrift('s2', [{ kind: 'create_instance', resourceName: 'db' }]);
  await s.recordDrift('s1', []); // s1 fully resolved
  const all = await s.listDrift();
  assert.equal(all.length, 1);
  assert.equal(all[0].serverId, 's2');
});

test('consumeDrift removes and returns the item exactly once', async () => {
  const s = await store();
  await s.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web' }]);
  const [item] = await s.listDrift();
  const consumed = await s.consumeDrift(item.id);
  assert.deepEqual(consumed, item);
  assert.equal(await s.consumeDrift(item.id), null); // already consumed
  assert.deepEqual(await s.listDrift(), []);
});

test('getDrift reads without consuming', async () => {
  const s = await store();
  await s.recordDrift('s1', [{ kind: 'create_instance', resourceName: 'web' }]);
  const [item] = await s.listDrift();
  assert.deepEqual(await s.getDrift(item.id), item);
  assert.equal((await s.listDrift()).length, 1); // still there
});

test('getManaged returns an empty bucket for a server with nothing marked', async () => {
  const s = await store();
  assert.deepEqual(await s.getManaged('s1'), { instances: [], profiles: [], networks: [], storagePools: [] });
});

test('markManaged adds a resource name, is idempotent, and keeps servers/types separate', async () => {
  const s = await store();
  await s.markManaged('s1', 'instances', 'web');
  await s.markManaged('s1', 'instances', 'web'); // duplicate, no-op
  await s.markManaged('s1', 'profiles', 'gpu');
  await s.markManaged('s2', 'instances', 'db');
  assert.deepEqual(await s.getManaged('s1'), { instances: ['web'], profiles: ['gpu'], networks: [], storagePools: [] });
  assert.deepEqual(await s.getManaged('s2'), { instances: ['db'], profiles: [], networks: [], storagePools: [] });
});

test('unmarkManaged removes a resource name without disturbing others', async () => {
  const s = await store();
  await s.markManaged('s1', 'instances', 'web');
  await s.markManaged('s1', 'instances', 'db');
  await s.unmarkManaged('s1', 'instances', 'web');
  assert.deepEqual(await s.getManaged('s1'), { instances: ['db'], profiles: [], networks: [], storagePools: [] });
});

test('getManaged backfills networks/storagePools onto a pre-existing managed record that predates those buckets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gitops-store-'));
  const path = join(dir, 'gitops.json');
  // Simulates a real record persisted before this feature shipped — instances/profiles only,
  // no networks/storagePools keys at all (not just empty arrays).
  await writeFile(path, JSON.stringify({ schemaVersion: 1, configs: {}, drift: {}, managed: { s1: { instances: ['web'], profiles: [] } } }), 'utf8');
  const s = createGitopsStore(path);
  assert.deepEqual(await s.getManaged('s1'), { instances: ['web'], profiles: [], networks: [], storagePools: [] });
});

test('markManaged backfills networks/storagePools onto a pre-existing managed record that predates those buckets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gitops-store-'));
  const path = join(dir, 'gitops.json');
  await writeFile(path, JSON.stringify({ schemaVersion: 1, configs: {}, drift: {}, managed: { s1: { instances: ['web'], profiles: [] } } }), 'utf8');
  const s = createGitopsStore(path);
  await s.markManaged('s1', 'networks', 'lab-bridge');
  assert.deepEqual(await s.getManaged('s1'), { instances: ['web'], profiles: [], networks: ['lab-bridge'], storagePools: [] });
});

test('markManaged/unmarkManaged/getManaged round-trip for the networks and storagePools buckets', async () => {
  const s = await store();
  await s.markManaged('s1', 'networks', 'lab-bridge');
  await s.markManaged('s1', 'storagePools', 'fast-pool');
  assert.deepEqual(await s.getManaged('s1'), { instances: [], profiles: [], networks: ['lab-bridge'], storagePools: ['fast-pool'] });
  await s.unmarkManaged('s1', 'networks', 'lab-bridge');
  assert.deepEqual(await s.getManaged('s1'), { instances: [], profiles: [], networks: [], storagePools: ['fast-pool'] });
});

test('basePathFor defaults to servers/<server-name> when config.path is unset', () => {
  assert.equal(basePathFor({ path: '' }, { name: 'Incus Cluster' }), 'servers/Incus Cluster');
  assert.equal(basePathFor(null, { name: 'Incus Cluster' }), 'servers/Incus Cluster');
});

test('basePathFor honors an explicit config.path override', () => {
  assert.equal(basePathFor({ path: 'custom/dir' }, { name: 'Incus Cluster' }), 'custom/dir');
});
