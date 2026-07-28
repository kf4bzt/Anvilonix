import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('bulk selection is wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="select-all-instances"/);
  assert.match(html, /id="bulk-bar"[^>]*op-only/);
  assert.match(html, /data-bulk="start"/);
  assert.match(html, /data-bulk="delete"/);
  assert.match(js, /const selectedInstances = new Set\(\)/);
  assert.match(js, /function updateBulkBar\(/);
  assert.match(js, /class="row-check"|className = 'row-check'/);
});
