import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

// Splits a raw SSE response body into its parsed data: payloads, in order.
function parseSSE(text) {
  return text.split('\n\n').filter(Boolean).map((frame) => {
    const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
    return JSON.parse(dataLine.slice(5).trim());
  });
}

async function* genOf(events) {
  for (const e of events) yield e;
}

function textDelta(text) { return { type: 'text_delta', text }; }
function toolUse(name, input) { return { type: 'tool_use', id: 'toolu_test', name, input }; }
function usageEvent(inputTokens, outputTokens) { return { type: 'usage', inputTokens, outputTokens }; }

test('POST /api/assistant/chat/stream streams a plain reply token-by-token, then a matching done event', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chatStream: () => genOf([textDelta('tardis-lab has '), textDelta('3 running instances.')]),
  });
  const buildSnapshot = async () => 'snapshot text';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat/stream').send({ messages: [{ role: 'user', content: 'how many instances?' }] });
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/event-stream/);
  const events = parseSSE(res.text);
  const tokenEvents = events.filter((e) => e.type === 'token');
  assert.equal(tokenEvents.map((e) => e.text).join(''), 'tardis-lab has 3 running instances.');
  const done = events.at(-1);
  assert.equal(done.type, 'done');
  assert.equal(done.reply, 'tardis-lab has 3 running instances.');
  assert.equal(done.trimmed, false);
  assert.equal(done.pendingAction, undefined);
});

test('POST /api/assistant/chat/stream never forwards a tool_use event as token text, but still resolves a pendingAction in the done event', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    chatStream: () => genOf([textDelta('I will start it.\n'), toolUse('start_instance', { server: 'tardis-lab', instance: 'web' })]),
  });
  const buildSnapshot = async () => 'snapshot text';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat/stream').send({ messages: [{ role: 'user', content: 'start web' }] });
  const events = parseSSE(res.text);
  const tokenText = events.filter((e) => e.type === 'token').map((e) => e.text).join('');
  assert.equal(tokenText, 'I will start it.\n');
  assert.doesNotMatch(tokenText, /start_instance/);
  const done = events.at(-1);
  assert.equal(done.type, 'done');
  assert.equal(done.reply, 'I will start it.\n');
  assert.equal(typeof done.pendingAction.id, 'string');
  assert.match(done.pendingAction.description, /web/);
});

test('POST /api/assistant/chat/stream emits round_continue when a round turns out to be an internal read-tool call, then streams the following round normally', async () => {
  let calls = 0;
  const resolveAssistant = async () => ({
    enabled: true,
    chatStream: () => {
      calls += 1;
      if (calls === 1) return genOf([toolUse('list_instances', { server: 'tardis-lab' })]);
      return genOf([textDelta('tardis-lab has 1 instance.')]);
    },
  });
  const buildSnapshot = async () => 'snapshot text';
  const clientFactory = async () => ({ listInstances: async () => [] });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot, clientFactory });
  const agent = await loggedInAgent(app);
  await agent.post('/api/servers').send({ name: 'tardis-lab', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const res = await agent.post('/api/assistant/chat/stream').send({ messages: [{ role: 'user', content: 'how many instances?' }] });
  const events = parseSSE(res.text);
  assert.equal(events.some((e) => e.type === 'round_continue'), true);
  const continueIdx = events.findIndex((e) => e.type === 'round_continue');
  const beforeContinue = events.slice(0, continueIdx).filter((e) => e.type === 'token');
  // The read-tool round produced no visible prose alongside it, so nothing should
  // have streamed before the round_continue signal.
  assert.equal(beforeContinue.length, 0);
  const afterContinue = events.slice(continueIdx + 1);
  assert.equal(afterContinue.filter((e) => e.type === 'token').map((e) => e.text).join(''), 'tardis-lab has 1 instance.');
  const done = events.at(-1);
  assert.equal(done.type, 'done');
  assert.equal(done.reply, 'tardis-lab has 1 instance.');
});

test('POST /api/assistant/chat/stream returns a normal JSON error (not SSE) when the assistant is not enabled, since nothing has streamed yet', async () => {
  const resolveAssistant = async () => ({ enabled: false });
  const buildSnapshot = async () => 'snapshot text';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat/stream').send({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(res.status, 501);
  assert.doesNotMatch(res.headers['content-type'] || '', /text\/event-stream/);
  assert.match(res.body.error, /Jarvis AI tab/);
});

test('POST /api/assistant/chat/stream frames a mid-stream failure as an error event and still ends the response cleanly', async () => {
  const resolveAssistant = async () => ({
    enabled: true,
    // eslint-disable-next-line require-yield
    chatStream: async function* () { throw new Error('provider connection reset'); },
  });
  const buildSnapshot = async () => 'snapshot text';
  const { app } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat/stream').send({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(res.status, 200); // headers were already sent as SSE before the failure
  const events = parseSSE(res.text);
  const errorEvent = events.find((e) => e.type === 'error');
  assert.ok(errorEvent, 'expected an error event in the stream');
  // A plain Error (no .expose) is deliberately not leaked verbatim to the client.
  assert.equal(errorEvent.message, 'internal error');
});

test('POST /api/assistant/chat/stream returns 400 when messages is missing, same as the non-streaming route', async () => {
  const resolveAssistant = async () => ({ enabled: true, chatStream: () => genOf([textDelta('unused')]) });
  const { app } = await makeApp({ resolveAssistant, buildSnapshot: async () => 's' });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat/stream').send({});
  assert.equal(res.status, 400);
});

test('a streamed usage event is captured and recorded into the usage store, without ever being forwarded as a token', async () => {
  const { createAssistantUsageStore } = await import('../lib/assistantUsageStore.js');
  const resolveAssistant = async () => ({
    enabled: true, provider: 'gemini', model: 'gemini-x',
    chatStream: () => genOf([textDelta('tardis-lab has 3 instances.'), usageEvent(60, 15)]),
  });
  const buildSnapshot = async () => 'snapshot text';
  const { app, dir } = await makeApp({ resolveAssistant, buildSnapshot });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/assistant/chat/stream').send({ messages: [{ role: 'user', content: 'how many instances?' }] });
  const events = parseSSE(res.text);
  assert.equal(events.some((e) => e.type === 'usage'), false); // never forwarded to the client as its own frame
  const tokenText = events.filter((e) => e.type === 'token').map((e) => e.text).join('');
  assert.equal(tokenText, 'tardis-lab has 3 instances.');
  const usageStore = createAssistantUsageStore(join(dir, 'assistant-usage.json'));
  const snap = await usageStore.snapshot();
  assert.deepEqual(snap.totals, { inputTokens: 60, outputTokens: 15, cacheWriteTokens: 0, cacheReadTokens: 0, turns: 1 });
  assert.deepEqual(snap.byProvider.gemini, { inputTokens: 60, outputTokens: 15, cacheWriteTokens: 0, cacheReadTokens: 0, turns: 1 });
});
