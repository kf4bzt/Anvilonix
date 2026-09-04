import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, saveConfig } from '../lib/config.js';

test('loadConfig returns defaults for a nonexistent file', async () => {
  const cfg = await loadConfig('/tmp/anv-nonexistent-config-file.json');
  assert.equal(cfg.host, '0.0.0.0');
  assert.equal(cfg.port, 8080);
  assert.equal(cfg.sessionSecret, '');
});

test('SESSION_SECRET env var overrides whatever is in the config file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'config.json');
  await saveConfig(path, { host: '0.0.0.0', port: 8080, sessionSecret: 'from-file' });

  const before = await loadConfig(path);
  assert.equal(before.sessionSecret, 'from-file');

  process.env.SESSION_SECRET = 'from-env';
  t.after(() => { delete process.env.SESSION_SECRET; });
  const after = await loadConfig(path);
  assert.equal(after.sessionSecret, 'from-env');
});

test('SESSION_SECRET env var applies even when no config file exists yet', async () => {
  process.env.SESSION_SECRET = 'from-env-only';
  try {
    const cfg = await loadConfig('/tmp/anv-nonexistent-config-file-2.json');
    assert.equal(cfg.sessionSecret, 'from-env-only');
  } finally {
    delete process.env.SESSION_SECRET;
  }
});
