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
  // Inject a fake by temporarily monkey-patching is not available here (no DI param on createAssistant per the
  // interface) — instead this test exercises the REAL dispatch path with a fake global fetch, matching how
  // lib/assistantProviders/*.js's own tests already inject fetchFn one level down; createAssistant itself doesn't
  // take a fetchFn param (that would leak an implementation detail up two layers) — it always uses the real fetch
  // via the provider module's own default, so this test uses globalThis.fetch stubbing for this one integration check.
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
