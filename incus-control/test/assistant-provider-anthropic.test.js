import test from 'node:test';
import assert from 'node:assert/strict';
import { send, stream } from '../lib/assistantProviders/anthropic.js';
import { streamOf } from './_sse.js';
import { textMessage } from '../lib/assistantMessages.js';

test('send posts to the Anthropic Messages API and returns a canonical text-only assistant message', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Explanation here.' }] }) };
  };
  const messages = [textMessage('user', 'log line')];
  const result = await send({ apiKey: 'sk-test', model: 'claude-haiku-4-5-20251001', system: 'You explain logs.', messages, fetchFn });
  assert.deepEqual(result, { role: 'assistant', content: [{ type: 'text', text: 'Explanation here.' }] });
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].opts.headers['x-api-key'], 'sk-test');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.model, 'claude-haiku-4-5-20251001');
  assert.equal(body.system, 'You explain logs.');
  assert.deepEqual(body.messages, [{ role: 'user', content: [{ type: 'text', text: 'log line' }] }]);
  assert.equal(body.tools, undefined);
});

test('send() attaches usage when the response carries a usage field, omits it entirely when absent', async () => {
  const withUsage = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 42, output_tokens: 7 } }) });
  const result = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn: withUsage });
  assert.deepEqual(result.usage, { inputTokens: 42, outputTokens: 7, cacheWriteTokens: 0, cacheReadTokens: 0 });

  const withoutUsage = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) });
  const result2 = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn: withoutUsage });
  assert.equal('usage' in result2, false);
});

test('send() surfaces cache_creation_input_tokens/cache_read_input_tokens as cacheWriteTokens/cacheReadTokens when present', async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 42, output_tokens: 7, cache_creation_input_tokens: 950, cache_read_input_tokens: 0 } }) });
  const result = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn });
  assert.deepEqual(result.usage, { inputTokens: 42, outputTokens: 7, cacheWriteTokens: 950, cacheReadTokens: 0 });
});

test('a multi-turn messages array is translated to Anthropic\'s content-block shape unchanged (it is what the canonical shape was modeled on)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  const messages = [textMessage('user', 'first'), textMessage('assistant', 'reply'), textMessage('user', 'second')];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  assert.deepEqual(JSON.parse(calls[0].body).messages, messages);
});

test('a custom baseUrl is respected', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  await send({ apiKey: 'sk-test', baseUrl: 'https://my-proxy.example', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn });
  assert.equal(calls[0], 'https://my-proxy.example/v1/messages');
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid x-api-key/.test(e.message),
  );
});

test('when tools are provided, they are translated to Anthropic\'s {name, description, input_schema} shape, with a cache breakpoint on the last one', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  const tools = [{ name: 'list_instances', kind: 'read', description: 'List instances.', parameters: { type: 'object', properties: { server: { type: 'string' } }, required: ['server'] } }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], tools, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.tools, [{ name: 'list_instances', description: 'List instances.', input_schema: tools[0].parameters, cache_control: { type: 'ephemeral' } }]);
});

test('when systemStatic is given and actually prefixes system, the system field splits into a cached static block plus an uncached dynamic block', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  await send({ apiKey: 'k', model: 'm', system: 'You are Jarvis.\n\nFleet snapshot: 2 servers.', systemStatic: 'You are Jarvis.', messages: [textMessage('user', 'hi')], fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.system, [
    { type: 'text', text: 'You are Jarvis.', cache_control: { type: 'ephemeral' } },
    { type: 'text', text: '\n\nFleet snapshot: 2 servers.' },
  ]);
});

test('when systemStatic is absent, system is sent as the plain string it always was (explainText\'s single-shot calls take this path)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  await send({ apiKey: 'k', model: 'm', system: 'You explain logs.', messages: [textMessage('user', 'hi')], fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.equal(body.system, 'You explain logs.');
});

test('when systemStatic does not actually prefix system, the split is skipped and system is sent as-is (never silently drops or corrupts content)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  await send({ apiKey: 'k', model: 'm', system: 'Something else entirely.', systemStatic: 'You are Jarvis.', messages: [textMessage('user', 'hi')], fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.equal(body.system, 'Something else entirely.');
});

test('a response containing a tool_use content block is parsed into a canonical tool_use block', async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'Checking now.' }, { type: 'tool_use', id: 'toolu_1', name: 'list_instances', input: { server: 'tardis-lab' } }] }) });
  const result = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn });
  assert.deepEqual(result, { role: 'assistant', content: [{ type: 'text', text: 'Checking now.' }, { type: 'tool_use', id: 'toolu_1', name: 'list_instances', input: { server: 'tardis-lab' } }] });
});

test('a tool_result content block in an outgoing message is translated to Anthropic\'s tool_use_id field', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) }; };
  const messages = [
    { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'list_instances', input: { server: 's' } }] },
    { role: 'user', content: [{ type: 'tool_result', toolUseId: 'toolu_1', toolName: 'list_instances', content: '[]' }] },
  ];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.messages[1], { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '[]' }] });
});

test('stream() requests stream:true and yields each content_block_delta text_delta in order as discriminated text_delta events', async () => {
  const calls = [];
  const sse = [
    'event: message_start\ndata: {"type":"message_start"}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, body: streamOf(sse) }; };
  const events = [];
  for await (const e of stream({ apiKey: 'sk-test', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [{ type: 'text_delta', text: 'Hello' }, { type: 'text_delta', text: ' world' }]);
  assert.equal(JSON.parse(calls[0].opts.body).stream, true);
});

test('stream() throws the same shaped exposed error as send() on a non-OK response, without ever reading body as a stream', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) });
  const gen = stream({ apiKey: 'bad', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn });
  await assert.rejects(
    () => gen.next(),
    (e) => e.statusCode === 401 && e.expose === true && /invalid x-api-key/.test(e.message),
  );
});

test('stream() ignores non-text-delta events (e.g. message_start/message_stop) and malformed data lines', async () => {
  const sse = [
    'event: message_start\ndata: {"type":"message_start"}\n\n',
    'data: not valid json\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
  ];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [], fetchFn })) events.push(e);
  assert.deepEqual(events, [{ type: 'text_delta', text: 'ok' }]);
});

test('stream() accumulates a tool_use block across content_block_start/input_json_delta/content_block_stop and yields it once complete', async () => {
  const sse = [
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"list_instances","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"server\\""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":":\\"tardis-lab\\"}"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  ];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [{ type: 'tool_use', id: 'toolu_1', name: 'list_instances', input: { server: 'tardis-lab' } }]);
});

test('stream() yields text_delta and tool_use events in the order they arrive, when a round mixes both', async () => {
  const sse = [
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Checking now."}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_2","name":"list_networks","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"server\\":\\"s\\"}"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
  ];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [
    { type: 'text_delta', text: 'Checking now.' },
    { type: 'tool_use', id: 'toolu_2', name: 'list_networks', input: { server: 's' } },
  ]);
});

test('stream() yields a usage event combining message_start\'s input_tokens with message_delta\'s output_tokens', async () => {
  const sse = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hi"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":5}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [
    { type: 'text_delta', text: 'Hi' },
    { type: 'usage', inputTokens: 100, outputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0 },
  ]);
});

test('stream() carries message_start\'s cache_creation_input_tokens/cache_read_input_tokens through to the usage event as cacheWriteTokens/cacheReadTokens', async () => {
  const sse = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100,"cache_creation_input_tokens":950,"cache_read_input_tokens":0}}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":5}}\n\n',
  ];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [{ type: 'usage', inputTokens: 100, outputTokens: 5, cacheWriteTokens: 950, cacheReadTokens: 0 }]);
});
