import test from 'node:test';
import assert from 'node:assert/strict';
import { createAssistant } from '../lib/assistant.js';
import { textMessage } from '../lib/assistantMessages.js';

test('enabled is true only for a recognized provider with its required credential present', () => {
  assert.equal(createAssistant({ provider: 'anthropic', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'anthropic', apiKey: '' }).enabled, false);
  assert.equal(createAssistant({ provider: 'openai', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'gemini', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'ollama', baseUrl: 'http://x:11434' }).enabled, true); // no apiKey needed
  assert.equal(createAssistant({ provider: 'ollama', baseUrl: '' }).enabled, false);
  assert.equal(createAssistant({ provider: 'openrouter', apiKey: 'k' }).enabled, true);
  assert.equal(createAssistant({ provider: 'openrouter', apiKey: '' }).enabled, false);
  assert.equal(createAssistant({ provider: 'not-a-real-provider', apiKey: 'k' }).enabled, false);
  assert.equal(createAssistant({ provider: undefined }).enabled, false);
  assert.equal(createAssistant({}).enabled, false);
});

test('explainText dispatches to the anthropic provider module with the resolved kind-based system prompt and default model, unwrapping the canonical reply to a plain string', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'sk-test' });
    const result = await assistant.explainText({ text: 'log line', kind: 'log' });
    assert.equal(result, 'ok');
    assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
    const body = JSON.parse(calls[0].opts.body);
    assert.equal(body.model, 'claude-haiku-4-5-20251001');
    assert.match(body.system, /log/i);
    assert.deepEqual(body.messages, [{ role: 'user', content: [{ type: 'text', text: 'log line' }] }]);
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
  globalThis.fetch = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k', model: 'some-other-model' });
    await assistant.explainText({ text: 'x', kind: 'log' });
    assert.equal(JSON.parse(calls[0].body).model, 'some-other-model');
  } finally { globalThis.fetch = originalFetch; }
});

test('the returned assistant object exposes provider and the resolved model (default or override), for usage attribution', () => {
  assert.deepEqual(
    { provider: createAssistant({ provider: 'anthropic', apiKey: 'k' }).provider, model: createAssistant({ provider: 'anthropic', apiKey: 'k' }).model },
    { provider: 'anthropic', model: 'claude-haiku-4-5-20251001' },
  );
  const withOverride = createAssistant({ provider: 'anthropic', apiKey: 'k', model: 'custom-model' });
  assert.equal(withOverride.model, 'custom-model');
});

test('chat dispatches to the anthropic provider module with the caller-supplied system prompt and full canonical messages array, returning the canonical reply', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'sk-test' });
    const messages = [textMessage('user', 'first'), textMessage('assistant', 'reply'), textMessage('user', 'second')];
    const result = await assistant.chat({ messages, system: 'You are Jarvis. Fleet snapshot: 2 servers.' });
    assert.deepEqual(result, { role: 'assistant', content: [{ type: 'text', text: 'ok' }] });
    const body = JSON.parse(calls[0].opts.body);
    assert.equal(body.system, 'You are Jarvis. Fleet snapshot: 2 servers.');
    assert.deepEqual(body.messages, messages);
    assert.equal(body.model, 'claude-haiku-4-5-20251001'); // default model still resolved the same way
    assert.equal(body.tools, undefined);
  } finally { globalThis.fetch = originalFetch; }
});

test('chat passes tools through to the provider module when supplied', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k' });
    const tools = [{ name: 'list_instances', kind: 'read', description: 'List instances.', parameters: { type: 'object', properties: { server: { type: 'string' } }, required: ['server'] } }];
    await assistant.chat({ messages: [textMessage('user', 'x')], system: 's', tools });
    const body = JSON.parse(calls[0].body);
    assert.deepEqual(body.tools, [{ name: 'list_instances', description: 'List instances.', input_schema: tools[0].parameters, cache_control: { type: 'ephemeral' } }]);
  } finally { globalThis.fetch = originalFetch; }
});

test('chat passes a provider-returned usage field through unchanged', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, output_tokens: 4 } }) });
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k' });
    const result = await assistant.chat({ messages: [textMessage('user', 'x')], system: 's' });
    assert.deepEqual(result.usage, { inputTokens: 10, outputTokens: 4, cacheWriteTokens: 0, cacheReadTokens: 0 });
  } finally { globalThis.fetch = originalFetch; }
});

test('chat does NOT perform kind-based system prompt lookup — it always uses the caller-supplied system string verbatim', async () => {
  const originalFetch = globalThis.fetch;
  let capturedSystem;
  globalThis.fetch = async (url, opts) => { capturedSystem = JSON.parse(opts.body).system; return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k' });
    await assistant.chat({ messages: [textMessage('user', 'x')], system: 'custom snapshot text, not a kind lookup' });
    assert.equal(capturedSystem, 'custom snapshot text, not a kind lookup');
  } finally { globalThis.fetch = originalFetch; }
});

test('chatStream dispatches to the anthropic provider module\'s stream(), yielding discriminated text_delta events as they arrive', async () => {
  const originalFetch = globalThis.fetch;
  const encoder = new TextEncoder();
  globalThis.fetch = async () => ({
    ok: true,
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n'));
        controller.enqueue(encoder.encode('event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}}\n\n'));
        controller.close();
      },
    }),
  });
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'sk-test' });
    const events = [];
    for await (const e of assistant.chatStream({ messages: [textMessage('user', 'hi')], system: 's' })) events.push(e);
    assert.deepEqual(events, [{ type: 'text_delta', text: 'Hello' }, { type: 'text_delta', text: ' world' }]);
  } finally { globalThis.fetch = originalFetch; }
});

test('the ollama provider dispatches chatStream through the openai module\'s stream(), with apiKey cleared and /v1 appended to baseUrl', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const encoder = new TextEncoder();
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      }),
    };
  };
  try {
    const assistant = createAssistant({ provider: 'ollama', apiKey: 'should-be-ignored', baseUrl: 'http://ollama.local:11434' });
    const events = [];
    for await (const e of assistant.chatStream({ messages: [textMessage('user', 'x')], system: 's' })) events.push(e);
    assert.deepEqual(events, [{ type: 'text_delta', text: 'ok' }]);
    assert.equal(calls[0].url, 'http://ollama.local:11434/v1/chat/completions');
    assert.equal('Authorization' in calls[0].opts.headers, false);
  } finally { globalThis.fetch = originalFetch; }
});

test('the ollama provider dispatches chat through the openai module, with apiKey cleared and /v1 appended to baseUrl', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'ollama', apiKey: 'should-be-ignored', baseUrl: 'http://ollama.local:11434' });
    await assistant.chat({ messages: [textMessage('user', 'x')], system: 's' });
    assert.equal(calls[0].url, 'http://ollama.local:11434/v1/chat/completions');
    assert.equal('Authorization' in calls[0].opts.headers, false);
  } finally { globalThis.fetch = originalFetch; }
});

test('the openrouter provider dispatches chat through the openai module, at the fixed OpenRouter base URL, with the given apiKey (not baseUrl-configurable like ollama)', async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'openrouter', apiKey: 'sk-or-test', baseUrl: 'this-should-be-ignored' });
    await assistant.chat({ messages: [textMessage('user', 'x')], system: 's' });
    assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-or-test');
  } finally { globalThis.fetch = originalFetch; }
});

test('the openrouter provider dispatches chatStream through the openai module\'s stream(), at the fixed OpenRouter base URL', async () => {
  const originalFetch = globalThis.fetch;
  const encoder = new TextEncoder();
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: true,
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      }),
    };
  };
  try {
    const assistant = createAssistant({ provider: 'openrouter', apiKey: 'sk-or-test' });
    const events = [];
    for await (const e of assistant.chatStream({ messages: [textMessage('user', 'x')], system: 's' })) events.push(e);
    assert.deepEqual(events, [{ type: 'text_delta', text: 'ok' }]);
    assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  } finally { globalThis.fetch = originalFetch; }
});

test('explainText resolves a distinct system prompt for each of the alert/confidence/audit/update kinds, and an unrecognized kind still falls back to the default', async () => {
  const originalFetch = globalThis.fetch;
  const systems = [];
  globalThis.fetch = async (_url, opts) => { systems.push(JSON.parse(opts.body).system); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k' });
    for (const kind of ['alert', 'confidence', 'audit', 'update', 'not-a-real-kind']) {
      await assistant.explainText({ text: 'x', kind });
    }
    const [alertSys, confSys, auditSys, updateSys, fallbackSys] = systems;
    assert.match(alertSys, /alert/i);
    assert.match(confSys, /confidence/i);
    assert.match(auditSys, /audit/i);
    assert.match(updateSys, /update/i);
    assert.doesNotMatch(fallbackSys, /alert|confidence|audit log entry|flagged update/i);
    // all five system strings actually sent over the wire must be genuinely distinct
    assert.equal(new Set(systems).size, 5);
  } finally { globalThis.fetch = originalFetch; }
});

test('explainText resolves a distinct system prompt for the createInstance kind, reviewing a proposed spec rather than an existing one', async () => {
  const originalFetch = globalThis.fetch;
  let capturedSystem;
  globalThis.fetch = async (_url, opts) => { capturedSystem = JSON.parse(opts.body).system; return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  try {
    const assistant = createAssistant({ provider: 'anthropic', apiKey: 'k' });
    await assistant.explainText({ text: 'x', kind: 'createInstance' });
    assert.match(capturedSystem, /proposed/i);
    // must not collide with any of the five prompts added in the prior phase
    assert.doesNotMatch(capturedSystem, /\balert\b|\bconfidence\b|\baudit\b|\bupdate\b/i);
  } finally { globalThis.fetch = originalFetch; }
});
