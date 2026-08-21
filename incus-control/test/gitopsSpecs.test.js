import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadYamlFile, instanceSpecFromYaml, profileSpecFromYaml } from '../lib/gitopsSpecs.js';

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
