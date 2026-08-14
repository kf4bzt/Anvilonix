import test from 'node:test';
import assert from 'node:assert/strict';
import { send, stream } from '../lib/assistantProviders/openai.js';
import { streamOf } from './_sse.js';

test('send posts to the OpenAI chat/completions API, prepending the system message, and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ choices: [{ message: { content: 'Explanation here.' } }] }) }; };
  const messages = [{ role: 'user', content: 'log line' }];
  const result = await send({ apiKey: 'sk-test', model: 'gpt-4o-mini', system: 'You explain logs.', messages, fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer sk-test');
  const body = JSON.parse(calls[0].opts.body);
  assert.deepEqual(body.messages, [{ role: 'system', content: 'You explain logs.' }, { role: 'user', content: 'log line' }]);
});

test('a multi-turn messages array is appended after the system message, in order', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  const messages = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'second' }];
  await send({ apiKey: 'k', model: 'm', system: 's', messages, fetchFn });
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body.messages, [{ role: 'system', content: 's' }, ...messages]);
});

test('a custom baseUrl is respected (this is how Ollama is served by this same module)', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  await send({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  assert.equal(calls[0], 'http://ollama.local:11434/v1/chat/completions');
});

test('an empty/falsy apiKey omits the Authorization header entirely (the Ollama case)', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) }; };
  await send({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  assert.equal('Authorization' in calls[0].headers, false);
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid api key' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid api key/.test(e.message),
  );
});

test('stream() requests stream:true and yields each delta.content chunk in order, stopping at [DONE]', async () => {
  const calls = [];
  const sse = [
    'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":" world"}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, body: streamOf(sse) }; };
  const tokens = [];
  for await (const t of stream({ apiKey: 'sk-test', model: 'm', system: 's', messages: [{ role: 'user', content: 'hi' }], fetchFn })) tokens.push(t);
  assert.deepEqual(tokens, ['Hello', ' world']);
  assert.equal(JSON.parse(calls[0].opts.body).stream, true);
});

test('stream() also serves Ollama (custom baseUrl, no Authorization header) the same as send()', async () => {
  const calls = [];
  const sse = ['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n'];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, body: streamOf(sse) }; };
  const tokens = [];
  for await (const t of stream({ apiKey: '', baseUrl: 'http://ollama.local:11434/v1', model: 'llama3.1', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn })) tokens.push(t);
  assert.deepEqual(tokens, ['ok']);
  assert.equal(calls[0].url, 'http://ollama.local:11434/v1/chat/completions');
  assert.equal('Authorization' in calls[0].opts.headers, false);
});

test('stream() throws the same shaped exposed error as send() on a non-OK response', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid api key' } }) });
  const gen = stream({ apiKey: 'bad', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  await assert.rejects(
    () => gen.next(),
    (e) => e.statusCode === 401 && e.expose === true && /invalid api key/.test(e.message),
  );
});
