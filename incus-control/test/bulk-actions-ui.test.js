import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('bulk actions + confirm are wired', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(html, /id="bulk-confirm-dialog"/);
  assert.match(html, /id="bulk-confirm-input"/);
  assert.match(js, /function runBulk\(/);
  assert.match(js, /function applyBulk\(/);
  assert.match(js, /function summarizeBulkResults\(/);
  assert.match(js, /function openBulkConfirm\(/);
  assert.match(js, /data-bulk\]/); // buttons wired to runBulk
  assert.match(js, /\/snapshots`, \{ name: bulkName \}/); // bulk snapshot
});
