import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readAppSourceSync } from './_appSource.js';

const js = readAppSourceSync();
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

test('a wide table scrolls horizontally instead of squeezing its columns down to one letter per line', () => {
  // The old CSS forced the table (and its thead/tbody) to exactly 100% of the chat
  // bubble's width no matter how many columns the model produced — a 12-column reply
  // (name/type/status/ipv4/host/created/image/memory/cpuTime/cpuLimit/memoryLimit/
  // profiles, all real fields Jarvis's list_instances tool returns) never had anything
  // to overflow, so overflow-x:auto never triggered; instead every cell's text wrapped
  // via the inherited overflow-wrap:anywhere down to single characters per line.
  const fnBody = js.slice(js.indexOf('function renderJarvisMarkdown'), js.indexOf('function renderJarvisMessages'));
  assert.match(fnBody, /class="jarvis-table-scroll"/);
  assert.match(css, /\.jarvis-table-scroll\{[^}]*overflow-x:auto/);
  // The table itself must be free to grow past its wrapper (width:max-content, not a
  // hard 100%) and cells must not wrap, or there is nothing for the wrapper to scroll.
  assert.match(css, /\.jarvis-msg table\{[^}]*width:max-content/);
  assert.match(css, /\.jarvis-msg th,\.jarvis-msg td\{[^}]*white-space:nowrap/);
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

test('renderJarvisMarkdown wraps a completed table in the horizontal-scroll container', () => {
  const escapeStart = js.indexOf('function escapeHtml');
  const escapeSrc = js.slice(escapeStart, js.indexOf('\n', escapeStart) + 1);
  const start = js.indexOf('function renderJarvisMarkdown');
  const end = js.indexOf('function renderJarvisMessages');
  const src = escapeSrc + js.slice(start, end);
  // eslint-disable-next-line no-new-func
  const render = new Function(`${src}\nreturn renderJarvisMarkdown;`)();
  const table = '| Name | Type | Status | IPv4 |\n|---|---|---|---|\n| web-1 | Container | Running | 10.0.0.5 |';
  const result = render(table);
  assert.match(result, /<div class="jarvis-table-scroll"><table>/);
  assert.match(result, /<\/table><\/div>/);
});

test('renderJarvisMarkdown renders a fenced code block as <pre><code>, not stray backticks', () => {
  // Previously unhandled entirely: a ``` line matched none of the table/bullet/heading
  // branches, so it (and the lines inside the fence) fell into the plain-paragraph
  // branch, which ran inline()'s single-backtick <code> regex against them — producing
  // stray "``" artifacts and a single <code> span with a literal <br> inside it, instead
  // of a real multi-line code block.
  const escapeStart = js.indexOf('function escapeHtml');
  const escapeSrc = js.slice(escapeStart, js.indexOf('\n', escapeStart) + 1);
  const start = js.indexOf('function renderJarvisMarkdown');
  const end = js.indexOf('function renderJarvisMessages');
  const src = escapeSrc + js.slice(start, end);
  // eslint-disable-next-line no-new-func
  const render = new Function(`${src}\nreturn renderJarvisMarkdown;`)();
  const input = 'Run this on the joining host:\n\n```\nincus admin init --auth-token TOKEN --cluster-address 10.0.0.5\n```\n\nThen it will join.';
  const result = render(input);
  assert.match(result, /<pre><code>incus admin init --auth-token TOKEN --cluster-address 10\.0\.0\.5<\/code><\/pre>/);
  assert.doesNotMatch(result, /``/);
});

test('renderJarvisMarkdown preserves a language tag on the fence without leaking it into the code text, and keeps multiple lines intact', () => {
  const escapeStart = js.indexOf('function escapeHtml');
  const escapeSrc = js.slice(escapeStart, js.indexOf('\n', escapeStart) + 1);
  const start = js.indexOf('function renderJarvisMarkdown');
  const end = js.indexOf('function renderJarvisMessages');
  const src = escapeSrc + js.slice(start, end);
  // eslint-disable-next-line no-new-func
  const render = new Function(`${src}\nreturn renderJarvisMarkdown;`)();
  const result = render('```bash\necho hi\nls -la\n```');
  assert.match(result, /<pre><code>echo hi\nls -la<\/code><\/pre>/);
  assert.doesNotMatch(result, /bash/);
});

test('renderJarvisMarkdown terminates on an unterminated fence (streamed but not yet closed), instead of looping forever', () => {
  // Same class of bug as the unterminated-table-row fix: a fence opened mid-stream but
  // not yet closed must still make progress through the line array on every render pass.
  const escapeStart = js.indexOf('function escapeHtml');
  const escapeSrc = js.slice(escapeStart, js.indexOf('\n', escapeStart) + 1);
  const start = js.indexOf('function renderJarvisMarkdown');
  const end = js.indexOf('function renderJarvisMessages');
  const src = escapeSrc + js.slice(start, end);
  // eslint-disable-next-line no-new-func
  const render = new Function(`${src}\nreturn renderJarvisMarkdown;`)();
  const partial = 'Run this:\n\n```\nincus admin init --auth-token TOKEN';
  const start2 = Date.now();
  const result = render(partial);
  assert.ok(Date.now() - start2 < 1000);
  assert.match(result, /incus admin init/);
});

test('fenced code block CSS exists and lets long command lines scroll horizontally', () => {
  assert.match(css, /\.jarvis-msg pre\{[^}]*overflow-x:auto/);
  assert.match(css, /\.jarvis-msg pre code\{[^}]*background:none/);
});
