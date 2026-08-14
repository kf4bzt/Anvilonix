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

test('a stream that closes without a terminal SSE event is treated as an interrupted connection, not silently ignored', () => {
  // Only 'done' and 'error' are terminal — a dropped connection or a proxy timing out an
  // idle-too-long response makes reader.read() resolve with `done: true` rather than
  // throwing, so the for-await loop over readSSE() would otherwise end normally with
  // neither ever having arrived: no exception means the catch block never runs either,
  // so the bubble is left however it last was (empty, or mid-reply) forever, with nothing
  // telling the human Jarvis isn't still "thinking".
  const fnBody = js.slice(js.indexOf('async function sendJarvisMessage'), js.indexOf('function askJarvisAbout'));
  assert.match(fnBody, /let reachedTerminalEvent = false;/);
  assert.match(fnBody, /reachedTerminalEvent = true;\s*\n\s*\/\/ Authoritative final text/);
  assert.match(fnBody, /evt\.type === 'error'\) \{\s*\n\s*reachedTerminalEvent = true;/);
  assert.match(fnBody, /if \(!reachedTerminalEvent\) throw new Error\('the connection was interrupted before Jarvis finished replying'\);/);
});

test('an interrupted turn that lost nothing visible gets one silent automatic retry before surfacing an error', () => {
  const fnBody = js.slice(js.indexOf('async function sendJarvisMessage'), js.indexOf('function askJarvisAbout'));
  assert.match(fnBody, /async function sendJarvisMessage\(text, \{ isRetry = false \} = \{\}\)/);
  assert.match(fnBody, /if \(gotNothing && !isRetry && retryable\) return sendJarvisMessage\(text, \{ isRetry: true \}\);/);
});

test('a turn that still fails after the automatic retry (or lost partial content) surfaces a visible error with a manual Retry button', () => {
  const fnBody = js.slice(js.indexOf('async function sendJarvisMessage'), js.indexOf('function askJarvisAbout'));
  assert.match(fnBody, /jarvisMessages\.push\(\{ role: 'system', content: `Unable to get a response: \$\{err\.message\}`, retryText: text \}\);/);
  assert.match(js, /function renderJarvisRetryButton\(m\) \{/);
  assert.match(js, /data-jarvis-retry="\$\{escapeHtml\(m\.retryText\)\}"/);
  assert.match(js, /const retryText = e\.target\?\.dataset\?\.jarvisRetry;\s*\n\s*if \(retryText\) \{ sendJarvisMessage\(retryText\); return; \}/);
});

// Real execution of readSSE + sendJarvisMessage against a stubbed fetch/localStorage —
// the source-assertion tests above prove the code SAYS the right thing; these prove it
// actually behaves that way at runtime, which matters here specifically because the
// earlier table/code-fence bugs this session were both real infinite loops that static
// checks alone wouldn't have caught.
function makeSendJarvisMessage() {
  const readSseStart = js.indexOf('async function* readSSE');
  const readSseSrc = js.slice(readSseStart, js.indexOf('async function sendJarvisMessage'));
  const sendStart = js.indexOf('async function sendJarvisMessage');
  const sendEnd = js.indexOf('function askJarvisAbout');
  const sendSrc = js.slice(sendStart, sendEnd);
  const harness = `
    let jarvisMessages = [];
    let renderCount = 0;
    function renderJarvisMessages() { renderCount += 1; }
    function speakJarvisReply() {}
    ${readSseSrc}
    ${sendSrc}
    return { sendJarvisMessage, getMessages: () => jarvisMessages, getRenderCount: () => renderCount };
  `;
  // eslint-disable-next-line no-new-func
  return new Function(harness)();
}
function sseResponse(frames) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const f of frames) controller.enqueue(encoder.encode(f));
      controller.close();
    },
  });
  return { ok: true, body: stream };
}
function sseFrame(obj) { return `data: ${JSON.stringify(obj)}\n\n`; }

test('a stream that ends mid-reply with no terminal event triggers exactly one silent retry, which then succeeds', async () => {
  const { sendJarvisMessage, getMessages } = makeSendJarvisMessage();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return sseResponse([]); // connection drops before anything streams
    return sseResponse([sseFrame({ type: 'done', reply: 'Here are the instances.', trimmed: false })]);
  };
  await sendJarvisMessage('list every instance');
  assert.equal(calls, 2);
  const messages = getMessages();
  assert.equal(messages.length, 2);
  assert.equal(messages[0].content, 'list every instance');
  assert.equal(messages[1].content, 'Here are the instances.');
  assert.ok(!messages.some((m) => m.retryText));
});

test('a stream that drops after streaming partial content does NOT auto-retry, and surfaces a manual Retry instead', async () => {
  const { sendJarvisMessage, getMessages } = makeSendJarvisMessage();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    // Some tokens arrive, then the connection closes without a 'done' — never gets a
    // second call, since silently discarding the partial reply would be worse than
    // leaving it visible with an explicit error.
    return sseResponse([sseFrame({ type: 'token', text: 'Here are the ' })]);
  };
  await sendJarvisMessage('list every instance');
  assert.equal(calls, 1);
  const messages = getMessages();
  assert.equal(messages.length, 3);
  assert.equal(messages[1].content, 'Here are the ');
  assert.match(messages[2].content, /Unable to get a response/);
  assert.equal(messages[2].retryText, 'list every instance');
});

test('two consecutive drops with nothing streamed retry once automatically, then surface a manual Retry — never an infinite loop', async () => {
  const { sendJarvisMessage, getMessages } = makeSendJarvisMessage();
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return sseResponse([]); };
  await sendJarvisMessage('are there any stopped instances?');
  assert.equal(calls, 2);
  const messages = getMessages();
  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /Unable to get a response/);
  assert.equal(messages[1].retryText, 'are there any stopped instances?');
});

test('an explicit SSE error event is surfaced immediately with no automatic retry', async () => {
  const { sendJarvisMessage, getMessages } = makeSendJarvisMessage();
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return sseResponse([sseFrame({ type: 'error', message: 'assistant is not configured' })]);
  };
  await sendJarvisMessage('hello');
  assert.equal(calls, 1);
  const messages = getMessages();
  assert.equal(messages.length, 2);
  assert.match(messages[1].content, /assistant is not configured/);
  assert.equal(messages[1].retryText, 'hello');
});

test('a non-2xx HTTP response is surfaced immediately with no automatic retry either', () => {
  const fnBody = js.slice(js.indexOf('async function sendJarvisMessage'), js.indexOf('function askJarvisAbout'));
  assert.match(fnBody, /if \(!res\.ok\) \{\s*\n\s*retryable = false;/);
});
