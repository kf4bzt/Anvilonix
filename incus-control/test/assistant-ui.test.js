import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('Logs dialog has an Explain button, a privacy note, and an embedded explanation panel', () => {
  assert.match(html, /id="logs-explain"/);
  assert.match(html, /id="logs-explanation"/);
  assert.match(html, /Anthropic/);
});

test('the Explain button is gated on /api/assistant/status and reads the currently-displayed log text at click-time', () => {
  assert.match(js, /\/api\/assistant\/status/);
  assert.match(js, /assistantEnabled/);
  assert.match(js, /\$\('#logs-content'\)\.textContent/);
  assert.match(js, /\/api\/assistant\/explain/);
});
