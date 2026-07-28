import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('config dialog has the resource + advanced editor and wiring', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="cfg-config-add"/);
  assert.match(html, /id="cfg-restart-note"/);
  assert.match(js, /function saveConfig\(/);
  assert.match(js, /instances\/\$\{encodeURIComponent\(configInstance\)\}\/config/);
  assert.match(js, /cfg-save-config/);
  assert.match(js, /cfg-save-config'\)\.disabled/);
});
