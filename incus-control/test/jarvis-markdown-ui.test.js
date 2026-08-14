import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('renderJarvisMarkdown exists and escapes text before doing any markdown-to-HTML conversion', () => {
  assert.match(js, /function renderJarvisMarkdown\(text\)/);
  const fnBody = js.slice(js.indexOf('function renderJarvisMarkdown'), js.indexOf('function renderJarvisMessages'));
  assert.match(fnBody, /const escaped = escapeHtml\(text\);/);
});

test('renderJarvisMessages renders message content through renderJarvisMarkdown, not raw escapeHtml', () => {
  const fnBody = js.slice(js.indexOf('function renderJarvisMessages'), js.indexOf('function renderJarvisMessages') + 700);
  assert.match(fnBody, /renderJarvisMarkdown\(m\.content\)/);
  assert.doesNotMatch(fnBody, /\$\{escapeHtml\(m\.content\)\}/);
});

test('the markdown renderer handles pipe tables, bold text, bullet lists, and inline code', () => {
  const fnBody = js.slice(js.indexOf('function renderJarvisMarkdown'), js.indexOf('function renderJarvisMessages'));
  assert.match(fnBody, /<table>/);
  assert.match(fnBody, /<strong>\$1<\/strong>/);
  assert.match(fnBody, /<ul>/);
  assert.match(fnBody, /<code>\$1<\/code>/);
});

test('table and message-bubble CSS exists, reusing established custom properties', () => {
  assert.match(css, /\.jarvis-msg table\{/);
  assert.match(css, /\.jarvis-msg th,\.jarvis-msg td\{border:1px solid var\(--edge\)/);
});

test('renderJarvisMarkdown renders a heading as bold text, never the literal # characters', () => {
  // escapeHtml is defined earlier in the file and referenced by renderJarvisMarkdown,
  // so it must be included in the extracted/evaluated source.
  const escapeStart = js.indexOf('function escapeHtml');
  const escapeSrc = js.slice(escapeStart, js.indexOf('\n', escapeStart) + 1);
  const start = js.indexOf('function renderJarvisMarkdown');
  const end = js.indexOf('function renderJarvisMessages');
  const src = escapeSrc + js.slice(start, end);
  // eslint-disable-next-line no-new-func
  const render = new Function(`${src}\nreturn renderJarvisMarkdown;`)();
  const result = render('### Instance Details');
  assert.match(result, /<strong>Instance Details<\/strong>/);
  assert.doesNotMatch(result, /#/);
});

test('renderJarvisMarkdown terminates on a pipe-row not (yet) followed by a separator row, instead of looping forever', () => {
  // Reproduces the exact partial state seen mid-stream: a table header line has
  // arrived over SSE but its "|---|---|" separator line has not landed yet. Every
  // other branch (table/bullet/heading) rejects this line and the old paragraph
  // branch explicitly excluded pipe-rows too, so nothing ever advanced `i` and the
  // renderer spun forever on every streamed Jarvis reply containing a table (e.g.
  // "list every instance") — freezing the whole tab, not just the chat panel.
  const escapeStart = js.indexOf('function escapeHtml');
  const escapeSrc = js.slice(escapeStart, js.indexOf('\n', escapeStart) + 1);
  const start = js.indexOf('function renderJarvisMarkdown');
  const end = js.indexOf('function renderJarvisMessages');
  const src = escapeSrc + js.slice(start, end);
  // eslint-disable-next-line no-new-func
  const render = new Function(`${src}\nreturn renderJarvisMarkdown;`)();
  const partial = 'Here are the instances currently running on the Incus Cluster:\n\n| Instance Name | Status |';
  const result = render(partial);
  assert.match(result, /Instance Name/);
});
