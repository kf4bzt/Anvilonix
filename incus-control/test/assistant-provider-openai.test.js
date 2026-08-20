import test from 'node:test';
import assert from 'node:assert/strict';
import { send, stream } from '../lib/assistantProviders/openai.js';
import { streamOf } from './_sse.js';
import { textMessage } from '../lib/assistantMessages.js';

test('send posts to the OpenAI chat/completions API, prepending the system message, and returns a canonical text-only assistant message', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'Explanation here.' } }] }) }; };
  const messages = [textMessage('user', 'log line')];
  const result = await send({ apiKey: 'sk-test', model: 'gpt-4o-mini', system: 'You explain logs.', messages, fetchFn });
  assert.deepEqual(result, { role: 'assistant', content: [{ type: 'text', text: 'Explanation here.' }] });
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-test');
  const body = JSON.parse(calls[0].opts.body);
  assert.deepEqual(body.messages, [{ role: 'system', content: 'You explain logs.' }, { role: 'user', content: 'log line' }]);
  assert.equal(body.tools, undefined);
});

test('send() attaches usage when the response carries a usage field, omits it entirely when absent', async () => {
  const withUsage = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 30, completion_tokens: 12 } }) });
  const result = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn: withUsage });
  assert.deepEqual(result.usage, { inputTokens: 30, outputTokens: 12 });

  const withoutUsage = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) });
  const result2 = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn: withoutUsage });
  assert.equal('usage' in result2, false);
});

test('a multi-turn messages array is appended after the system message, in order, flattened to plain-string content', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  const messages = [textMessage('user', 'first'), textMessage('assistant', 'reply'), textMessage('user', 'second')];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.messages, [{ role: 'system', content: 's' }, { role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'second' }]);
});

test('a custom baseUrl is respected (this is how Ollama is served by this same module)', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  await send({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', messages: [textMessage('user', 't')], fetchFn });
  assert.equal(calls[0], 'http://ollama.local:11434/v1/chat/completions');
});

test('an empty/falsy apiKey omits the Authorization header entirely (the Ollama case)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  await send({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', messages: [textMessage('user', 't')], fetchFn });
  assert.equal('Authorization' in calls[0].headers, false);
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid api key' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid api key/.test(e.message),
  );
});

test('when tools are provided, they are translated to OpenAI\'s {type:function, function:{...}} shape', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  const tools = [{ name: 'list_instances', kind: 'read', description: 'List instances.', parameters: { type: 'object', properties: { server: { type: 'string' } }, required: ['server'] } }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], tools, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.tools, [{ type: 'function', function: { name: 'list_instances', description: 'List instances.', parameters: tools[0].parameters } }]);
});

test('a response with a tool_calls entry is parsed into a canonical tool_use block, arguments JSON.parsed', async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'list_instances', arguments: '{"server":"tardis-lab"}' } }] } }] }) });
  const result = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn });
  assert.deepEqual(result, { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'list_instances', input: { server: 'tardis-lab' } }] });
});

test('a response with both prose content and a tool call includes both blocks', async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'Checking now.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'list_instances', arguments: '{"server":"s"}' } }] } }] }) });
  const result = await send({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn });
  assert.deepEqual(result, { role: 'assistant', content: [{ type: 'text', text: 'Checking now.' }, { type: 'tool_use', id: 'call_1', name: 'list_instances', input: { server: 's' } }] });
});

test('an outgoing assistant message with a tool_use block becomes an OpenAI tool_calls entry', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  const messages = [{ role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'list_instances', input: { server: 's' } }] }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.messages[1], { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'list_instances', arguments: '{"server":"s"}' } }] });
});

test('an outgoing tool_result block becomes its own role:tool message, not a user-role wrapper', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  const messages = [{ role: 'user', content: [{ type: 'tool_result', toolUseId: 'call_1', toolName: 'list_instances', content: '[]' }] }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.messages[1], { role: 'tool', tool_call_id: 'call_1', content: '[]' });
});

test('stream() requests stream:true and yields each delta.content chunk as a text_delta event, stopping at [DONE]', async () => {
  const calls = [];
  const sse = [
    'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":" world"}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, body: streamOf(sse) }; };
  const events = [];
  for await (const e of stream({ apiKey: 'sk-test', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [{ type: 'text_delta', text: 'Hello' }, { type: 'text_delta', text: ' world' }]);
  assert.equal(JSON.parse(calls[0].opts.body).stream, true);
  assert.equal(JSON.parse(calls[0].opts.body).stream_options.include_usage, true);
});

test('stream() yields a usage event from the final stream_options.include_usage chunk (empty choices, usage present)', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":50,"completion_tokens":3}}\n\n',
    'data: [DONE]\n\n',
  ];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [
    { type: 'text_delta', text: 'Hi' },
    { type: 'usage', inputTokens: 50, outputTokens: 3 },
  ]);
});

test('stream() also serves Ollama (custom baseUrl, no Authorization header) the same as send()', async () => {
  const calls = [];
  const sse = ['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n'];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, body: streamOf(sse) }; };
  const events = [];
  for await (const e of stream({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', messages: [textMessage('user', 't')], fetchFn })) events.push(e);
  assert.deepEqual(events, [{ type: 'text_delta', text: 'ok' }]);
  assert.equal(calls[0].url, 'http://ollama.local:11434/v1/chat/completions');
  assert.equal('Authorization' in calls[0].opts.headers, false);
});

test('stream() throws the same shaped exposed error as send() on a non-OK response', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid api key' } }) });
  const gen = stream({ apiKey: 'bad', model: 'm', system: 's', messages: [textMessage('user', 't')], fetchFn });
  await assert.rejects(
    () => gen.next(),
    (e) => e.statusCode === 401 && e.expose === true && /invalid api key/.test(e.message),
  );
});

test('stream() accumulates a tool call\'s streamed arguments fragments by index and yields it once the stream ends', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"list_instances","arguments":""}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"server\\""}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":\\"tardis-lab\\"}"}}]}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [{ type: 'tool_use', id: 'call_1', name: 'list_instances', input: { server: 'tardis-lab' } }]);
});

test('stream() yields text_delta events before the final tool_use event when a round mixes both', async () => {
  const sse = [
    'data: {"choices":[{"delta":{"content":"Checking now."}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_2","function":{"name":"list_networks","arguments":"{\\"server\\":\\"s\\"}"}}]}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const fetchFn = async () => ({ ok: true, body: streamOf(sse) });
  const events = [];
  for await (const e of stream({ apiKey: 'k', model: 'm', system: 's', messages: [textMessage('user', 'hi')], fetchFn })) events.push(e);
  assert.deepEqual(events, [
    { type: 'text_delta', text: 'Checking now.' },
    { type: 'tool_use', id: 'call_2', name: 'list_networks', input: { server: 's' } },
  ]);
});
