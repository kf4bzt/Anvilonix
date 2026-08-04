import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('New Instance dialog has a Load-from-template dropdown', () => {
  assert.match(html, /id="c-template"/);
  assert.match(js, /async function applyTemplate/);
  assert.match(js, /\/api\/templates/);
});

test('applyTemplate applies profiles/network/target best-effort (existence-checked against the live DOM), not unconditionally', () => {
  assert.match(js, /\.includes\(checkbox\.value\)|profiles \|\| \[\]\)\.includes/);
  assert.match(js, /c-network.*option|querySelectorAll\('#c-network option'\)/s);
});

test('applyTemplate restores ports via the existing portRow() builder, not a new port-rendering path', () => {
  assert.match(js, /portRow\(\)/);
});
