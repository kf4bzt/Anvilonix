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

// Builds the real loadJarvisMessages() from app.js, with a fake localStorage backing it —
// storageGet/storageSet (defined near the top of app.js) resolve `localStorage` as a free
// variable, which `new Function` bodies look up on the global object, so stubbing
// globalThis.localStorage is enough to run the actual persistence logic, not a re-implementation of it.
function makeLoadJarvisMessages() {
  const storageStart = js.indexOf('const storageGet');
  const storageEnd = js.indexOf('\n', js.indexOf('const storageSet')) + 1;
  const storageSrc = js.slice(storageStart, storageEnd);
  const start = js.indexOf('const JARVIS_MESSAGES_STORAGE_KEY');
  const end = js.indexOf('let jarvisMessages = loadJarvisMessages();');
  const src = storageSrc + js.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function(`${src}\nreturn loadJarvisMessages;`)();
}
function fakeLocalStorage(initial) {
  const store = { ...initial };
  return { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } };
}

test('conversation history persists across a reload: valid stored messages round-trip through loadJarvisMessages', () => {
  // Without this, closing or refreshing the tab silently dropped the whole conversation
  // (including any pendingAction still awaiting Approve/Reject) with no warning.
  const load = makeLoadJarvisMessages();
  const stored = [
    { role: 'user', content: 'list every instance' },
    { role: 'assistant', content: 'Here they are.' },
  ];
  globalThis.localStorage = fakeLocalStorage({ 'incus-control.jarvis.messages': JSON.stringify(stored) });
  assert.deepEqual(load(), stored);
});

test('loadJarvisMessages returns an empty conversation for missing or corrupt localStorage data, never throwing', () => {
  const load = makeLoadJarvisMessages();
  globalThis.localStorage = fakeLocalStorage({});
  assert.deepEqual(load(), []);
  globalThis.localStorage = fakeLocalStorage({ 'incus-control.jarvis.messages': 'not valid json{{{' });
  assert.deepEqual(load(), []);
  globalThis.localStorage = fakeLocalStorage({ 'incus-control.jarvis.messages': '"just a string, not an array"' });
  assert.deepEqual(load(), []);
});

test('loadJarvisMessages drops a dangling empty in-progress placeholder but keeps a completed empty-text action card', () => {
  // sendJarvisMessage() pushes an empty-content assistant bubble before the first token
  // arrives, then fills it in as the stream progresses. If the tab closed/reloaded
  // mid-stream, that placeholder is whatever last got persisted — with no way to resume
  // it and no pendingAction to show, it's just clutter, and would reach a provider as an
  // empty assistant turn on the next request (which some providers reject outright). A
  // real completed reply that happens to have no surrounding prose (just a proposed
  // action) must NOT be dropped by the same rule, since its pendingAction is real content.
  const load = makeLoadJarvisMessages();
  const stored = [
    { role: 'user', content: 'snapshot it' },
    { role: 'assistant', content: '' },
    { role: 'assistant', content: '', pendingAction: { id: 'abc', description: 'Create snapshot "x" on Incus Cluster' } },
  ];
  globalThis.localStorage = fakeLocalStorage({ 'incus-control.jarvis.messages': JSON.stringify(stored) });
  const result = load();
  assert.equal(result.length, 2);
  assert.equal(result[0].content, 'snapshot it');
  assert.ok(result[1].pendingAction);
});

test('renderJarvisMessages persists the (capped) conversation to localStorage on every render, and paints restored history on load', () => {
  assert.match(js, /storageSet\(JARVIS_MESSAGES_STORAGE_KEY, JSON\.stringify\(jarvisMessages\.slice\(-200\)\)\)/);
  assert.match(js, /if \(jarvisMessages\.length\) renderJarvisMessages\(\);/);
});
