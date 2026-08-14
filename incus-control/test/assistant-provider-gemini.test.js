import test from 'node:test';
import assert from 'node:assert/strict';
import { send, stream } from '../lib/assistantProviders/gemini.js';
import { streamOf } from './_sse.js';

test('send posts to the Gemini generateContent API with the key as a query param, maps roles, and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Explanation here.' }] } }] }) }; };
  const messages = [{ role: 'user', content: 'log line' }];
  const result = await send({ apiKey: 'ai-key', model: 'gemini-2.0-flash', system: 'You explain logs.', messages, fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=ai-key');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.system_instruction.parts[0].text, 'You explain logs.');
  assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: 'log line' }] }]);
});

test('a multi-turn messages array maps assistant -> model role, preserving order', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push(opts); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  const messages = [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply' }, { role: 'user', content: 'second' }];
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
  await send({ apiKey: 'k', baseUrl: 'https://my-proxy.example/v1beta', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  assert.equal(calls[0], 'https://my-proxy.example/v1beta/models/m:generateContent?key=k');
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'API key not valid' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn }),
    (e) => e.statusCode === 400 && e.expose === true && /API key not valid/.test(e.message),
  );
});

test('stream() requests the streamGenerateContent method with alt=sse and yields each candidate text chunk in order', async () => {
  const calls = [];
  const sse = [
    'data: {"candidates":[{"content":{"parts":[{"text":"Hello"}],"role":"model"}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":" world"}]}}]}\n\n',
  ];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, body: streamOf(sse) }; };
  const tokens = [];
  for await (const t of stream({ apiKey: 'ai-key', model: 'gemini-2.0-flash', system: 's', messages: [{ role: 'user', content: 'hi' }], fetchFn })) tokens.push(t);
  assert.deepEqual(tokens, ['Hello', ' world']);
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse&key=ai-key');
});

test('stream() throws the same shaped exposed error as send() on a non-OK response', async () => {
  const fetchFn = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'API key not valid' } }) });
  const gen = stream({ apiKey: 'bad', model: 'm', system: 's', messages: [{ role: 'user', content: 't' }], fetchFn });
  await assert.rejects(
    () => gen.next(),
    (e) => e.statusCode === 400 && e.expose === true && /API key not valid/.test(e.message),
  );
});
