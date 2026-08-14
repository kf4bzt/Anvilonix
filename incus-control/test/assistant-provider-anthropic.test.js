import test from 'node:test';
import assert from 'node:assert/strict';
import { send, stream } from '../lib/assistantProviders/anthropic.js';
import { streamOf } from './_sse.js';

test('send posts to the Anthropic Messages API with the messages array as given and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'Explanation here.' }] }) };
  };
  const messages = [{ role: 'user', content: 'log line' }];
  const result = await send({ apiKey: 'sk-test', model: 'claude-haiku-4-5-20251001', system: 'You explain logs.', messages, fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].opts.headers['x-api-key'], 'sk-test');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.model, 'claude-haiku-4-5-20251001');
  assert.equal(body.system, 'You explain logs.');
  assert.deepEqual(body.messages, messages);
});

test('a multi-turn messages array is sent through unchanged (Anthropic already uses this shape natively)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  const messages = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'second' }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  assert.deepEqual(JSON.parse(calls[0].body).messages, messages);
});

test('a custom baseUrl is respected', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ content: [{ text: 'ok' }] }) }; };
  await send({ apiKey: 'sk-test', baseUrl: 'https://my-proxy.example', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  assert.equal(calls[0], 'https://my-proxy.example/v1/messages');
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid x-api-key/.test(e.message),
  );
});

test('stream() requests stream:true and yields each content_block_delta text_delta in order', async () => {
  const calls = [];
  const sse = [
    'event: message_start\ndata: {"type":"message_start"}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, body: streamOf(sse) }; };
  const tokens = [];
  for await (const t of stream({ apiKey: 'sk-test', model: 'm', system: 's', messages: [{ role: 'user', content: 'hi' }], fetchFn })) tokens.push(t);
  assert.deepEqual(tokens, ['Hello', ' world']);
  assert.equal(JSON.parse(calls[0].opts.body).stream, true);
});

test('stream() throws the same shaped exposed error as send() on a non-OK response, without ever reading body as a stream', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) });
  const gen = stream({ apiKey: 'bad', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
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
  const tokens = [];
  for await (const t of stream({ apiKey: 'k', model: 'm', system: 's', messages: [], fetchFn })) tokens.push(t);
  assert.deepEqual(tokens, ['ok']);
});
