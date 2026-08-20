import test from 'node:test';
import assert from 'node:assert/strict';
import { send, stream } from '../lib/assistantProviders/gemini.js';
import { streamOf } from './_sse.js';
import { textMessage } from '../lib/assistantMessages.js';

test('send posts to the Gemini generateContent API with the key as a query param, maps roles, and returns a canonical text-only assistant message', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Explanation here.' }] } }] }) }; };
  const messages = [textMessage('user', 'log line')];
  const result = await send({ apiKey: 'ai-key', model: 'gemini-2.0-flash', system: 'You explain logs.', messages, fetchFn });
  assert.deepEqual(result, { role: 'assistant', content: [{ type: 'text', text: 'Explanation here.' }] });
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=ai-key');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.system_instruction.parts[0].text, 'You explain logs.');
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'log line' }] }]);
  assert.equal(body.tools, undefined);
});

test('send() attaches usage when the response carries usageMetadata, omits it entirely when absent', async () => {
  const withUsage = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }], usageMetadata: { promptTokenCount: 60, candidatesTokenCount: 15 } }) });
  const result = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn: withUsage });
  assert.deepEqual(result.usage, { inputTokens: 60, outputTokens: 15 });

  const withoutUsage = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) });
  const result2 = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn: withoutUsage });
  assert.equal('usage' in result2, false);
});

test('a multi-turn messages array maps assistant -> model role, preserving order', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  const messages = [textMessage('user', 'first'), textMessage('assistant', 'reply'), textMessage('user', 'second')];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.contents, [
    { role: 'user', parts: [{ text: 'first' }] },
    { role: 'model', parts: [{ text: 'reply' }] },
    { role: 'user', parts: [{ text: 'second' }] },
  ]);
});

test('a custom baseUrl is respected', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  await send({ apiKey: 'k', baseUrl: 'https://my-proxy.example/v1beta', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn });
  assert.equal(calls[0], 'https://my-proxy.example/v1beta/models/m:generateContent?key=k');
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'API key not valid' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn }),
    (e) => e.statusCode === 400 && e.expose === true && /API key not valid/.test(e.message),
  );
});

test('when tools are provided, they are translated to Gemini\'s function_declarations shape', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  const tools = [{ name: 'list_instances', kind: 'read', description: 'List instances.', parameters: { type: 'object', properties: { server: { type: 'string' } }, required: ['server'] } }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], tools, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.tools, [{ function_declarations: [{ name: 'list_instances', description: 'List instances.', parameters: tools[0].parameters }] }]);
});

test('a response containing a functionCall part is parsed into a canonical tool_use block with a synthesized id', async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Checking now.' }, { functionCall: { name: 'list_instances', args: { server: 'tardis-lab' } } }] } }] }) });
  const result = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn });
  assert.equal(result.content.length, 2);
  assert.deepEqual(result.content[0], { type: 'text', text: 'Checking now.' });
  assert.equal(result.content[1].type, 'tool_use');
  assert.equal(result.content[1].name, 'list_instances');
  assert.deepEqual(result.content[1].input, { server: 'tardis-lab' });
  assert.equal(typeof result.content[1].id, 'string');
  assert.ok(result.content[1].id.length > 0);
});

test('a tool_use content block in an outgoing message is translated to a functionCall part (no id — Gemini correlates by name)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  const messages = [{ role: 'assistant', content: [{ type: 'tool_use', id: 'synthetic-1', name: 'list_instances', input: { server: 's' } }] }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.contents[0], { role: 'model', parts: [{ functionCall: { name: 'list_instances', args: { server: 's' } } }] });
});

test('a tool_result content block in an outgoing message is translated to a functionResponse part keyed by name', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  const messages = [{ role: 'user', content: [{ type: 'tool_result', toolUseId: 'synthetic-1', toolName: 'list_instances', content: '[]' }] }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.contents[0], { role: 'user', parts: [{ functionResponse: { name: 'list_instances', response: { content: '[]' } } }] });
});

test('stream() requests the streamGenerateContent method with alt=sse and yields each candidate text chunk as a text_delta event', async () => {
  const calls = [];
  const sse = [
    'data: {"candidates":[{"content":{"parts":[{"text":"Hello"}],"role":"model"}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":" world"}]}}]}\n\n',
  ];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, body: streamOf(sse) }; };
  const events = [];
  for await (const e of stream({ apiKey: 'ai-key', model: 'gemini-2.0-flash', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [{ type: 'text_delta', text: 'Hello' }, { type: 'text_delta', text: ' world' }]);
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse&key=ai-key');
});

test('stream() throws the same shaped exposed error as send() on a non-OK response', async () => {
  const fetchFn = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'API key not valid' } }) });
  const gen = stream({ apiKey: 'bad', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn });
  await assert.rejects(
    () => gen.next(),
    (e) => e.statusCode === 400 && e.expose === true && /API key not valid/.test(e.message),
  );
});

// Documents the adapter's flagged, unverified assumption (see gemini.js's stream()
// comment): a functionCall part is assumed to arrive atomically in one SSE frame,
// never fragmented token-by-token like OpenAI/Anthropic tool-call arguments. This
// fixture is the "happy path" for that assumption — a whole functionCall in a
// single frame parses correctly. It is NOT a test that split functionCall frames
// are handled (they aren't, by design, per the assumption) — if Gemini is ever
// observed streaming a functionCall in fragments, this adapter's stream() will
// need the same cross-chunk accumulator openai.js's stream() already has.
test('stream() yields a tool_use event the moment a whole functionCall part arrives in one frame', async () => {
  const sse = ['data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"list_instances","args":{"server":"tardis-lab"}}}]}}]}\n\n'];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'tool_use');
  assert.equal(events[0].name, 'list_instances');
  assert.deepEqual(events[0].input, { server: 'tardis-lab' });
  assert.equal(typeof events[0].id, 'string');
});

test('stream() yields text_delta before tool_use when a frame mixes both parts', async () => {
  const sse = ['data: {"candidates":[{"content":{"parts":[{"text":"Checking now."},{"functionCall":{"name":"list_networks","args":{"server":"s"}}}]}}]}\n\n'];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], { type: 'text_delta', text: 'Checking now.' });
  assert.equal(events[1].type, 'tool_use');
  assert.equal(events[1].name, 'list_networks');
});

test('stream() yields a usage event when a frame carries usageMetadata', async () => {
  const sse = [
    'data: {"candidates":[{"content":{"parts":[{"text":"Hi"}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[]}}],"usageMetadata":{"promptTokenCount":60,"candidatesTokenCount":15}}\n\n',
  ];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [
    { type: 'text_delta', text: 'Hi' },
    { type: 'usage', inputTokens: 60, outputTokens: 15 },
  ]);
});
