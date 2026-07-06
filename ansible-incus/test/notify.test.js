import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { shouldNotify, buildPayload, sendNotification, attachNotifier } from '../lib/notify.js';

test('shouldNotify matrix', () => {
  assert.equal(shouldNotify('both', 'success'), true);
  assert.equal(shouldNotify('both', 'failed'), true);
  assert.equal(shouldNotify('success', 'success'), true);
  assert.equal(shouldNotify('success', 'failed'), false);
  assert.equal(shouldNotify('failure', 'failed'), true);
  assert.equal(shouldNotify('failure', 'cancelled'), true);
  assert.equal(shouldNotify('failure', 'success'), false);
});

test('buildPayload summarizes the run', () => {
  const p = buildPayload({ id: 'abc', type: 'scheduled', target: 'f1:site.yml', status: 'failed',
    exitCode: 2, startedAt: '2026-07-05T00:00:00.000Z', endedAt: '2026-07-05T00:00:03.000Z' });
  assert.match(p.content, /f1:site\.yml/);
  assert.match(p.content, /failed/);
  assert.match(p.content, /exit 2/);
});

test('sendNotification no-ops without a webhook or when filtered out', async () => {
  assert.deepEqual(await sendNotification({ webhookUrl: null, on: 'both', run: { status: 'failed' } }), { sent: false });
  const r = await sendNotification({ webhookUrl: 'http://x', on: 'failure', run: { status: 'success' },
    fetchFn: () => { throw new Error('should not be called'); } });
  assert.equal(r.sent, false);
});

test('sendNotification POSTs the payload on a match', async () => {
  const calls = [];
  const fetchFn = async (url, opts) => { calls.push({ url, opts }); return { ok: true, status: 204 }; };
  const run = { id: 'abc', type: 'scheduled', target: 't', status: 'failed', exitCode: 1,
    startedAt: '2026-07-05T00:00:00.000Z', endedAt: '2026-07-05T00:00:01.000Z' };
  const r = await sendNotification({ webhookUrl: 'http://hook', on: 'failure', run, fetchFn });
  assert.equal(r.sent, true);
  assert.equal(calls[0].url, 'http://hook');
  assert.equal(calls[0].opts.method, 'POST');
  assert.match(calls[0].opts.body, /"content"/);
  assert.equal(calls[0].opts.headers['content-type'], 'application/json');
});

test('sendNotification swallows fetch errors', async () => {
  const r = await sendNotification({ webhookUrl: 'http://hook', on: 'both', run: { status: 'failed' },
    fetchFn: async () => { throw new Error('network down'); } });
  assert.equal(r.sent, false);
  assert.match(r.error, /network down/);
});

test('attachNotifier fires on a runner status event', async () => {
  const runner = new EventEmitter();
  const store = { list: async () => [{ id: 'abc', type: 'adhoc', target: 't', status: 'failed', exitCode: 1,
    startedAt: '2026-07-05T00:00:00.000Z', endedAt: '2026-07-05T00:00:01.000Z' }] };
  const getConfig = async () => ({ notify: { webhookUrl: 'http://hook', on: 'both' } });
  let called = false;
  attachNotifier({ runner, getConfig, store, fetchFn: async () => { called = true; return { ok: true, status: 204 }; } });
  runner.emit('status', { runId: 'abc', status: 'failed', exitCode: 1 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(called, true);
});
