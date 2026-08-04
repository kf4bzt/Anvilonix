import test from 'node:test';
import assert from 'node:assert/strict';
import { send } from '../lib/assistantProviders/gemini.js';

test('send posts to the Gemini generateContent API with the key as a query param and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Explanation here.' }] } }] }) }; };
  const result = await send({ apiKey: 'ai-key', model: 'gemini-2.0-flash', system: 'You explain logs.', text: 'log line', fetchFn });
  assert.equal(result, 'Explanation here.');
  assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=ai-key');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.system_instruction.parts[0].text, 'You explain logs.');
  assert.equal(body.contents[0].parts[0].text, 'log line');
});

test('a custom baseUrl is respected', async () => {
  const calls = [];
  const fetchFn = async (url) => { calls.push(url); return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  await send({ apiKey: 'k', baseUrl: 'https://my-proxy.example/v1beta', model: 'm', system: 's', text: 't', fetchFn });
  assert.equal(calls[0], 'https://my-proxy.example/v1beta/models/m:generateContent?key=k');
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'API key not valid' } }) });
  await assert.rejects(
    () => send({ apiKey: 'bad', model: 'm', system: 's', text: 't', fetchFn }),
    (e) => e.statusCode === 400 && e.expose === true && /API key not valid/.test(e.message),
  );
});
