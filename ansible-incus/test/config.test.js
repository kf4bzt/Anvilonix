import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig, loadConfig, saveConfig } from '../lib/config.js';

test('loadConfig returns defaults when file missing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const cfg = await loadConfig(join(dir, 'nope.json'));
  assert.equal(cfg.port, 8080);
  assert.equal(cfg.playbookFolders[0].id, 'default');
});

test('saveConfig then loadConfig round-trips', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-'));
  const p = join(dir, 'config.json');
  const cfg = defaultConfig();
  cfg.controllerIp = '192.168.1.50';
  await saveConfig(p, cfg);
  const raw = await readFile(p, 'utf8');
  assert.match(raw, /\n {2}"port"/); // pretty-printed
  const back = await loadConfig(p);
  assert.equal(back.controllerIp, '192.168.1.50');
});
