import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { playbookRunSpec } from '../lib/playbookRunSpec.js';

async function cfgWithFolder() {
  const dir = await mkdtemp(join(tmpdir(), 'prs-'));
  await writeFile(join(dir, 'site.yml'), '---\n[]\n');
  return { playbookFolders: [{ id: 'f1', label: 'T', path: dir }], inventoryPath: null, vaultPasswordFile: null };
}

test('builds cmd/args/target for a valid playbook', async () => {
  const cfg = await cfgWithFolder();
  const spec = playbookRunSpec(cfg, { folderId: 'f1', name: 'site.yml' });
  assert.equal(spec.cmd, 'ansible-playbook');
  assert.equal(spec.target, 'f1:site.yml');
  assert.ok(spec.args.some((a) => a.endsWith('site.yml')));
});

test('throws on unknown folder and on traversal name', async () => {
  const cfg = await cfgWithFolder();
  assert.throws(() => playbookRunSpec(cfg, { folderId: 'nope', name: 'site.yml' }), /unknown folderId/);
  assert.throws(() => playbookRunSpec(cfg, { folderId: 'f1', name: '../evil.yml' }), /invalid name/);
});
