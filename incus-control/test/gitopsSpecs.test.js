import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadYamlFile, parseYamlDoc, listYamlFiles, instanceSpecFromYaml, profileSpecFromYaml, networkSpecFromYaml, poolSpecFromYaml } from '../lib/gitopsSpecs.js';

async function tmpFile(name, content) {
  const dir = await mkdtemp(join(tmpdir(), 'gitops-specs-'));
  const path = join(dir, name);
  await writeFile(path, content, 'utf8');
  return path;
}

test('loadYamlFile parses a valid mapping document', async () => {
  const path = await tmpFile('web.yaml', 'name: web\ntype: container\nimage: ubuntu/24.04\n');
  const result = await loadYamlFile(path);
  assert.deepEqual(result, { ok: true, doc: { name: 'web', type: 'container', image: 'ubuntu/24.04' } });
});

test('loadYamlFile reports a parse error instead of throwing, for malformed YAML', async () => {
  const path = await tmpFile('bad.yaml', 'name: web\n  bad indent: [unterminated\n');
  const result = await loadYamlFile(path);
  assert.equal(result.ok, false);
  assert.match(result.error, /YAML parse error/);
});

test('loadYamlFile reports an error for an empty document, not a thrown exception', async () => {
  const path = await tmpFile('empty.yaml', '');
  const result = await loadYamlFile(path);
  assert.equal(result.ok, false);
  assert.match(result.error, /empty|YAML parse error/i);
});

test('loadYamlFile reports an error when the document is a list, not a mapping', async () => {
  const path = await tmpFile('list.yaml', '- a\n- b\n');
  const result = await loadYamlFile(path);
  assert.deepEqual(result, { ok: false, error: 'YAML document must be a mapping' });
});

test('instanceSpecFromYaml returns the validated spec for a valid document', () => {
  const spec = instanceSpecFromYaml({ name: 'web', type: 'container', image: 'ubuntu/24.04' }, 'tardis-lab');
  assert.deepEqual(spec, { name: 'web', type: 'container', image: 'ubuntu/24.04' });
});

test('instanceSpecFromYaml returns null for an invalid document (e.g. missing image)', () => {
  assert.equal(instanceSpecFromYaml({ name: 'web', type: 'container' }, 'tardis-lab'), null);
});

test('instanceSpecFromYaml round-trips a devices: array intact', () => {
  const devices = [{ name: 'eth0', type: 'nic', values: { network: 'br0' } }];
  const spec = instanceSpecFromYaml({ name: 'web', type: 'container', image: 'ubuntu/24.04', devices }, 'tardis-lab');
  assert.deepEqual(spec.devices, devices);
});

test('profileSpecFromYaml returns the validated spec, defaulted the same way validateToolCall already does', () => {
  const spec = profileSpecFromYaml({ name: 'gpu-profile', cpu: '4' }, 'tardis-lab');
  assert.deepEqual(spec, {
    name: 'gpu-profile', description: '', cpu: '4', memory: '',
    cloudInitUserData: '', cloudInitVendorData: '', cloudInitNetworkConfig: '',
    config: {}, devices: [],
  });
});

test('profileSpecFromYaml returns null for an invalid document (e.g. missing name)', () => {
  assert.equal(profileSpecFromYaml({ cpu: '4' }, 'tardis-lab'), null);
});

test('parseYamlDoc carries loadYamlFile\'s exact parsing behavior for raw text (no file on disk)', () => {
  assert.deepEqual(parseYamlDoc('name: web\ntype: container\n'), { ok: true, doc: { name: 'web', type: 'container' } });
  assert.equal(parseYamlDoc('name: web\n  bad indent: [unterminated\n').ok, false);
  assert.deepEqual(parseYamlDoc('- a\n- b\n'), { ok: false, error: 'YAML document must be a mapping' });
  assert.equal(parseYamlDoc('').ok, false);
});

test('loadYamlFile is unchanged after being rebuilt on top of parseYamlDoc (regression guard)', async () => {
  const path = await tmpFile('web2.yaml', 'name: web2\ntype: container\nimage: ubuntu/24.04\n');
  assert.deepEqual(await loadYamlFile(path), { ok: true, doc: { name: 'web2', type: 'container', image: 'ubuntu/24.04' } });
});

test('listYamlFiles lists only .yaml/.yml files directly inside a directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gitops-specs-'));
  await writeFile(join(dir, 'web.yaml'), 'name: web\n', 'utf8');
  await writeFile(join(dir, 'db.yml'), 'name: db\n', 'utf8');
  await writeFile(join(dir, 'README.md'), '# not yaml\n', 'utf8');
  const files = await listYamlFiles(dir);
  assert.deepEqual(files.map((f) => f.split('/').pop()).sort(), ['db.yml', 'web.yaml']);
});

test('listYamlFiles returns an empty list (not an error) for a directory that does not exist', async () => {
  assert.deepEqual(await listYamlFiles('/nonexistent/gitops-specs-dir'), []);
});

test('networkSpecFromYaml returns the validated spec for a valid document', () => {
  const spec = networkSpecFromYaml({ type: 'bridge', name: 'lab-bridge' }, 'tardis-lab');
  assert.deepEqual(spec, { type: 'bridge', name: 'lab-bridge', description: '', values: {}, perMember: {} });
});

test('networkSpecFromYaml returns null for an invalid document (e.g. missing type)', () => {
  assert.equal(networkSpecFromYaml({ name: 'lab-bridge' }, 'tardis-lab'), null);
});

test('poolSpecFromYaml returns the validated spec for a valid document', () => {
  const spec = poolSpecFromYaml({ driver: 'dir', name: 'fast-pool' }, 'tardis-lab');
  assert.deepEqual(spec, { driver: 'dir', name: 'fast-pool', description: '', values: {}, perMember: {} });
});

test('poolSpecFromYaml returns null for an invalid document (e.g. missing driver)', () => {
  assert.equal(poolSpecFromYaml({ name: 'fast-pool' }, 'tardis-lab'), null);
});
