import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readAppSource } from './_appSource.js';

test('config dialog has the resource + advanced editor and wiring', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readAppSource();
  assert.match(html, /id="cfg-config-add"/);
  assert.match(html, /id="cfg-restart-note"/);
  assert.match(js, /function saveConfig\(/);
  assert.match(js, /instances\/\$\{encodeURIComponent\(appState\.configInstance\)\}\/config/);
  assert.match(js, /cfg-save-config/);
  assert.match(js, /cfg-save-config'\)\.disabled/);
});
