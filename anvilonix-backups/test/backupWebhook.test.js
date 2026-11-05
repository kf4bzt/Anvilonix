import test from 'node:test';
import assert from 'node:assert/strict';
import { formatWebhook } from '../lib/backupWebhook.js';

const failed = { status: 'failed', sourceName: 'lab-01', instance: 'web-01', name: '', error: 'connection refused' };
const success = { status: 'success', sourceName: 'lab-01', instance: 'web-01', name: 'backup-20260904-030000', error: '' };

test('generic flavor is our JSON envelope', () => {
  const b = formatWebhook('generic', failed);
  assert.equal(b.event, 'failed');
  assert.equal(b.sourceName, 'lab-01');
  assert.equal(b.instance, 'web-01');
  assert.equal(b.error, 'connection refused');
  assert.ok(b.ts);
});

test('slack uses text, discord uses content, both name the source/instance and the error', () => {
  assert.match(formatWebhook('slack', failed).text, /lab-01/);
  assert.match(formatWebhook('slack', failed).text, /web-01/);
  assert.match(formatWebhook('slack', failed).text, /connection refused/);
  assert.match(formatWebhook('discord', failed).content, /lab-01/);
});

test('an unknown flavor falls back to the generic envelope', () => {
  const b = formatWebhook('nope', failed);
  assert.equal(b.event, 'failed');
});

test('a success event is formatted distinctly from a failure', () => {
  assert.equal(formatWebhook('generic', success).event, 'success');
  assert.doesNotMatch(formatWebhook('slack', success).text, /connection refused/);
  assert.match(formatWebhook('slack', success).text, /backup-20260904-030000/);
});

test('ntfy splits a topic URL into the server root and topic, including a self-hosted sub-path', async () => {
  const { ntfyTarget } = await import('../lib/backupWebhook.js');
  assert.deepEqual(ntfyTarget('https://ntfy.sh/homelab-backups'), { postUrl: 'https://ntfy.sh/', topic: 'homelab-backups' });
  assert.deepEqual(ntfyTarget('https://lab.example/ntfy/backups/'), { postUrl: 'https://lab.example/ntfy/', topic: 'backups' });
  assert.throws(() => ntfyTarget('https://ntfy.sh/'), /must end with the topic/);
});

test('ntfy flavor carries topic, title, message, priority and tags', () => {
  const b = formatWebhook('ntfy', failed, { topic: 't1' });
  assert.equal(b.topic, 't1');
  assert.match(b.title, /failed: web-01/);
  assert.match(b.message, /lab-01/);
  assert.match(b.message, /connection refused/);
  assert.equal(b.priority, 4);
  assert.deepEqual(b.tags, ['rotating_light']);
  assert.equal(formatWebhook('ntfy', success, { topic: 't1' }).priority, 2);
});

test('needs-review and stuck-deferral events are labelled distinctly; deferral says since when', () => {
  assert.match(formatWebhook('slack', { ...failed, status: 'needs-review' }).text, /^\[NEEDS REVIEW\]/);
  const stuck = { ...failed, status: 'deferred', since: '2026-11-04T02:00:42.643Z', error: 'Full coverage is unavailable' };
  assert.match(formatWebhook('discord', stuck).content, /^\[STUCK\] .*deferred since 2026-11-04T02:00:42.643Z — Full coverage/);
  assert.equal(formatWebhook('generic', stuck).since, '2026-11-04T02:00:42.643Z');
  assert.equal(formatWebhook('generic', failed).since, undefined);
});

test('postWebhook posts ntfy JSON to the server root with the auth header', async () => {
  const http = await import('node:http');
  const { postWebhook } = await import('../lib/backupWebhook.js');
  const got = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(b) }); res.end('{}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await postWebhook({ url: `http://127.0.0.1:${srv.address().port}/alerts`, flavor: 'ntfy', authHeader: 'Authorization', authValue: 'Bearer tk_x' }, failed);
  } finally { srv.close(); }
  assert.equal(got[0].path, '/');
  assert.equal(got[0].auth, 'Bearer tk_x');
  assert.equal(got[0].body.topic, 'alerts');
});
