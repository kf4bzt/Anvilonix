import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readAppSourceSync } from './_appSource.js';
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readAppSourceSync();

test('Logs dialog has an Explain button, a privacy note outside the collapsed explanation panel, and an embedded explanation panel', () => {
  assert.match(html, /id="logs-explain"/);
  assert.match(html, /id="logs-explanation"/);
  assert.match(html, /id="logs-explain-note"/);
  assert.match(html, /Anthropic/);
});

test('the privacy note is a sibling of the Explain button, not nested inside the (collapsible) result panel', () => {
  const explanationPanel = html.match(/<div id="logs-explanation"[\s\S]*?<\/div>\s*<\/div>/);
  assert.ok(explanationPanel, 'expected to find the #logs-explanation panel markup');
  assert.doesNotMatch(explanationPanel[0], /id="logs-explain-note"/);
});

test('the Explain button is gated on /api/assistant/status and reads the currently-displayed log text at click-time', () => {
  assert.match(js, /\/api\/assistant\/status/);
  assert.match(js, /appState\.assistantEnabled/);
  assert.match(js, /\$\('#logs-content'\)\.textContent/);
  assert.match(js, /\/api\/assistant\/explain/);
});

test('the privacy note is toggled with the same assistantEnabled gate as the Explain button itself', () => {
  assert.match(js, /#logs-explain-note'\)\.classList\.toggle\('hidden', !appState\.assistantEnabled\)/);
});

test('the Explain click handler surfaces truncation to the user rather than hiding it', () => {
  assert.match(js, /truncated/);
});
