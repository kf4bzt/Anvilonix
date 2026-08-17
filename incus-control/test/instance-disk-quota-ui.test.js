import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Config dialog has a Disk quota field next to CPU/Memory', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<label>Disk quota <input id="cfg-disk" placeholder="e\.g\. 20GiB, blank = unlimited" \/><\/label>/);
});

test('openConfig populates cfg-disk from the effective (expanded_devices) root device size', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf('async function openConfig(name)');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /const rootDevice = \(inst && inst\.expanded_devices && inst\.expanded_devices\.root\) \|\| \(inst && inst\.devices && inst\.devices\.root\) \|\| \{\};/);
  assert.match(fn, /\$\('#cfg-disk'\)\.value = rootDevice\.size \|\| '';/);
});

test('saveConfig sends the disk quota to its own /disk endpoint alongside the config save', async () => {
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const start = js.indexOf('async function saveConfig()');
  const end = js.indexOf('\n}', start);
  const fn = js.slice(start, end);
  assert.match(fn, /\/instances\/\$\{encodeURIComponent\(configInstance\)\}\/disk`, \{ size: \$\('#cfg-disk'\)\.value\.trim\(\) \}\)/);
});
