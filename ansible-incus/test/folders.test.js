import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { defaultConfig } from '../lib/config.js';
import { addFolder, removeFolder, getFolder, resolveInFolder } from '../lib/folders.js';

test('addFolder rejects non-directory path', () => {
  const cfg = defaultConfig();
  assert.throws(() => addFolder(cfg, { label: 'X', path: '/no/such/dir' }), /not a directory/);
});

test('addFolder registers an existing directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const cfg = defaultConfig();
  const entry = addFolder(cfg, { label: 'Homelab', path: dir });
  assert.ok(entry.id);
  assert.equal(getFolder(cfg, entry.id).label, 'Homelab');
});

test('removeFolder protects default', () => {
  const cfg = defaultConfig();
  assert.throws(() => removeFolder(cfg, 'default'), /default/);
});

test('resolveInFolder blocks traversal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const folder = { id: 'x', label: 'X', path: dir };
  assert.equal(resolveInFolder(folder, 'ok.yml'), resolve(dir, 'ok.yml'));
  assert.throws(() => resolveInFolder(folder, '../evil.yml'), /invalid name/);
  assert.throws(() => resolveInFolder(folder, 'sub/evil.yml'), /invalid name/);
});

test('addFolder stores an absolute path', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const cfg = defaultConfig();
  const entry = addFolder(cfg, { label: 'X', path: dir });
  assert.ok(isAbsolute(entry.path));
  assert.equal(entry.path, resolve(dir));
});

test('removeFolder throws for unknown id', () => {
  const cfg = defaultConfig();
  assert.throws(() => removeFolder(cfg, 'no-such-id'), /not found/);
});

test('resolveInFolder rejects ".", backslash, and absolute names', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const folder = { id: 'x', label: 'X', path: dir };
  assert.throws(() => resolveInFolder(folder, '.'), /invalid name/);
  assert.throws(() => resolveInFolder(folder, 'a\\b.yml'), /invalid name/);
  assert.throws(() => resolveInFolder(folder, '/etc/passwd'), /invalid name/);
});
