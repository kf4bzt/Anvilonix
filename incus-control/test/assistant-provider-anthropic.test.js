import test from 'node:test';
import assert from 'node:assert/strict';
import { send } from '../lib/assistantProviders/anthropic.js';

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
