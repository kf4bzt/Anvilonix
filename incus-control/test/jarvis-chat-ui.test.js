import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('the Jarvis launcher button and chat panel exist in the markup', () => {
  assert.match(html, /id="jarvis-launcher"/);
  assert.match(html, /id="jarvis-panel"/);
  assert.match(html, /id="jarvis-messages"/);
  assert.match(html, /id="jarvis-form"/);
});

test('the launcher starts hidden and the panel does NOT start hidden (open state is CSS-transform-driven, not display:none)', () => {
  assert.match(html, /id="jarvis-launcher" class="topbar-bell ghost hidden"/);
  assert.doesNotMatch(html, /id="jarvis-panel" class="[^"]*hidden/);
});

test('the launcher is gated by assistantEnabled in app.js', () => {
  assert.match(js, /jarvis-launcher['"]\)\.classList\.toggle\('hidden', !assistantEnabled\)/);
});

test('submitting the chat form streams from POST /api/assistant/chat/stream with the accumulated messages', () => {
  assert.match(js, /fetch\('\/api\/assistant\/chat\/stream'/);
  assert.match(js, /body: JSON\.stringify\(\{ messages: jarvisMessages\.slice\(0, -1\) \}\)/);
});

test('the streaming reply is consumed via readSSE, handling token/round_continue/done/error events', () => {
  assert.match(js, /async function\* readSSE\(response\)/);
  assert.match(js, /for await \(const evt of readSSE\(res\)\)/);
  assert.match(js, /evt\.type === 'token'/);
  assert.match(js, /evt\.type === 'round_continue'/);
  assert.match(js, /evt\.type === 'done'/);
  assert.match(js, /evt\.type === 'error'/);
});

test('the panel open state is a CSS class, not inline display toggling', () => {
  assert.match(css, /\.jarvis-panel\.open\{transform:translateX\(0\)\}/);
});
