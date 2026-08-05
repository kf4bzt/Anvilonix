import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistant } from '../lib/assistant.js';

test('enabled is true only for a recognized provider with its required credential present', () => {
  assert.equal(createAssistant({ provider: 'anthropic', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'anthropic', apiKey: '' }).enabled, false);
  assert.equal(createAssistant({ provider: 'openai', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'gemini', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'ollama', baseUrl: 'http://x:11434' }).enabled, true); // no apiKey needed
  assert.equal(createAssistant({ provider: 'ollama', baseUrl: '' }).enabled, false);
  assert.equal(createAssistant({ provider: 'not-a-real-provider', apiKey: 'k' }).enabled, false);
  assert.equal(createAssistant({ provider: undefined }).enabled, false);
  assert.equal(createAssistant({}).enabled, false);
});

test('explainText dispatches to the anthropic provider module with the resolved kind-based system prompt and default model', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'sk-test' });
    const result = await assistant.explainText({ text: 'log line', kind: 'log' });
    assert.equal(result, 'ok');
    assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
    const body = JSON.parse(calls[0].opts.body);
    assert.equal(body.model, 'claude-haiku-4-5-20251001');
    assert.match(body.system, /log/i);
    assert.deepEqual(body.messages, [{ role: 'user', content: 'log line' }]);
  } finally { globalThis.fetch = originalFetch; }
});

test('the ollama provider dispatches through the openai module, with apiKey cleared and /v1 appended to baseUrl', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'ollama', apiKey: 'should-be-ignored', baseUrl: 'http://ollama.local:11434' });
    await assistant.explainText({ text: 'x', kind: 'log' });
    assert.equal(calls[0].url, 'http://ollama.local:11434/v1/chat/completions');
    assert.equal('Authorization' in calls[0].opts.headers, false);
  } finally { globalThis.fetch = originalFetch; }
});

test('an explicit model overrides the per-provider default', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k', model: 'some-other-model' });
    await assistant.explainText({ text: 'x', kind: 'log' });
    assert.equal(JSON.parse(calls[0].body).model, 'some-other-model');
  } finally { globalThis.fetch = originalFetch; }
});

test('chat dispatches to the anthropic provider module with the caller-supplied system prompt and full messages array', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'sk-test' });
    const messages = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'second' }];
    const result = await assistant.chat({ messages, system: 'You are Jarvis. Fleet snapshot: 2 servers.' });
    assert.equal(result, 'ok');
    const body = JSON.parse(calls[0].opts.body);
    assert.equal(body.system, 'You are Jarvis. Fleet snapshot: 2 servers.');
    assert.deepEqual(body.messages, messages);
    assert.equal(body.model, 'claude-haiku-4-5-20251001'); // default model still resolved the same way
  } finally { globalThis.fetch = originalFetch; }
});

test('chat does NOT perform kind-based system prompt lookup — it always uses the caller-supplied system string verbatim', async () => {
  const originalFetch = globalThis.fetch;
  let capturedSystem;
  globalThis.fetch = async (url, opts) => { capturedSystem = JSON.parse(opts.body).system; return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k' });
    await assistant.chat({ messages: [{ role: 'user', content: 'x' }], system: 'custom snapshot text, not a kind lookup' });
    assert.equal(capturedSystem, 'custom snapshot text, not a kind lookup');
  } finally { globalThis.fetch = originalFetch; }
});

test('the ollama provider dispatches chat through the openai module, with apiKey cleared and /v1 appended to baseUrl', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'ollama', apiKey: 'should-be-ignored', baseUrl: 'http://ollama.local:11434' });
    await assistant.chat({ messages: [{ role: 'user', content: 'x' }], system: 's' });
    assert.equal(calls[0].url, 'http://ollama.local:11434/v1/chat/completions');
    assert.equal('Authorization' in calls[0].opts.headers, false);
  } finally { globalThis.fetch = originalFetch; }
});
