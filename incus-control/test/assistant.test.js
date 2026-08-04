import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { explainText } from '../lib/assistant.js';

test('the configured model identifier is the current Haiku-tier model, not the retired placeholder', () => {
  const src = fs.readFileSync(new URL('../lib/assistant.js', import.meta.url), 'utf8');
  assert.match(src, /const MODEL = 'claude-haiku-4-5-20251001';/);
  assert.doesNotMatch(src, /claude-3-5-haiku-latest/);
});

test('explainText posts to the Anthropic Messages API with the right headers/body and parses the response text', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'This log shows a normal startup sequence.' }] }) };
  };
  const result = await explainText({ apiKey: 'sk-test', text: 'systemd[1]: Started.', kind: 'log', fetchFn });
  assert.equal(result, 'This log shows a normal startup sequence.');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(calls[0].opts.headers['x-api-key'], 'sk-test');
  assert.equal(calls[0].opts.headers['anthropic-version'], '2023-06-01');
  const body = JSON.parse(calls[0].opts.body);
  assert.equal(body.messages[0].content, 'systemd[1]: Started.');
  assert.match(body.system, /log/i); // the 'log' kind's framing mentions logs
});

test('an unknown kind falls back to a generic framing rather than throwing', async () => {
  const fetchFn = async () => ({ ok: true, json: async () => ({ content: [{ type: 'text', text: 'ok' }] }) });
  await assert.doesNotReject(() => explainText({ apiKey: 'sk-test', text: 'x', kind: 'something-not-yet-defined', fetchFn }));
});

test('a non-OK response throws an exposed error with the HTTP status code', async () => {
  const fetchFn = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) });
  await assert.rejects(
    () => explainText({ apiKey: 'bad-key', text: 'x', kind: 'log', fetchFn }),
    (e) => e.statusCode === 401 && e.expose === true && /invalid x-api-key/.test(e.message),
  );
});
