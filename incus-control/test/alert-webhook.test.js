import test from 'node:test';
import assert from 'node:assert/strict';
import { formatWebhook, formatDigestWebhook } from '../lib/alertWebhook.js';

const ev = { severity: 'critical', title: 'web is down', message: 'details', serverId: 's', state: 'firing' };

test('generic flavor is our JSON envelope', () => {
  const b = formatWebhook('generic', ev);
  assert.equal(b.event, 'firing');
  assert.equal(b.title, 'web is down');
  assert.equal(b.serverId, 's');
});

test('slack uses text, discord uses content, resolved is marked', () => {
  assert.match(formatWebhook('slack', ev).text, /\[critical\] web is down/);
  assert.match(formatWebhook('discord', ev).content, /web is down/);
  assert.match(formatWebhook('slack', { ...ev, state: 'resolved' }).text, /resolved/);
});

const digest = { generatedAt: '2026-08-19T00:00:00Z', servers: 3, instances: 12, running: 10, alerts: { total: 2, critical: 1, warning: 1 }, confidence: { score: 82, label: 'Good' }, outdatedServers: 1 };

test('digest generic flavor mirrors the totals shape', () => {
  const b = formatDigestWebhook('generic', digest);
  assert.equal(b.event, 'digest');
  assert.equal(b.servers, 3);
  assert.deepEqual(b.alerts, { total: 2, critical: 1, warning: 1 });
  assert.deepEqual(b.confidence, { score: 82, label: 'Good' });
  assert.equal(b.outdatedServers, 1);
});

test('digest slack uses text, discord uses content, both readable multi-line summaries', () => {
  const slack = formatDigestWebhook('slack', digest).text;
  const discord = formatDigestWebhook('discord', digest).content;
  for (const line of [slack, discord]) {
    assert.match(line, /3 servers, 12 instances \(10 running\)/);
    assert.match(line, /2 active \(1 critical\)/);
    assert.match(line, /82% \(Good\)/);
    assert.match(line, /1 server outdated/);
  }
});

test('digest formatting reads cleanly when there are no alerts, no outdated servers, and no confidence score', () => {
  const clean = { generatedAt: '2026-08-19T00:00:00Z', servers: 1, instances: 2, running: 2, alerts: { total: 0, critical: 0, warning: 0 }, confidence: null, outdatedServers: 0 };
  const text = formatDigestWebhook('slack', clean).text;
  assert.match(text, /Alerts: none active/);
  assert.match(text, /Confidence: unavailable/);
  assert.match(text, /Updates: all up to date/);
});

import { ntfyTarget, meetsMinimum, postWebhook } from '../lib/alertWebhook.js';
import http from 'node:http';

test('ntfy splits the topic URL and formats title, priority and tags', () => {
  assert.deepEqual(ntfyTarget('https://ntfy.sh/lab-alerts'), { postUrl: 'https://ntfy.sh/', topic: 'lab-alerts' });
  assert.deepEqual(ntfyTarget('https://push.example.com/ntfy/lab'), { postUrl: 'https://push.example.com/ntfy/', topic: 'lab' });
  assert.throws(() => ntfyTarget('https://ntfy.sh/'), /must end with the topic/);
  const firing = formatWebhook('ntfy', ev, { topic: 'lab' });
  assert.deepEqual(firing, { topic: 'lab', title: 'web is down', message: 'details', priority: 5, tags: ['rotating_light'] });
  const resolved = formatWebhook('ntfy', { ...ev, state: 'resolved' }, { topic: 'lab' });
  assert.equal(resolved.title, 'web is down (resolved)');
  assert.equal(resolved.priority, 3);
  assert.equal(formatWebhook('ntfy', { ...ev, severity: 'warning' }, { topic: 'lab' }).priority, 4);
  const d = formatDigestWebhook('ntfy', digest, { topic: 'lab' });
  assert.equal(d.title, 'Fleet health digest');
  assert.match(d.message, /2 active \(1 critical\)/);
});

test('minimum severity: at least the minimum passes, resolutions follow their alert, old webhooks send everything', () => {
  assert.equal(meetsMinimum({}, { severity: 'info' }), true);
  assert.equal(meetsMinimum({ minSeverity: 'warning' }, { severity: 'info' }), false);
  assert.equal(meetsMinimum({ minSeverity: 'warning' }, { severity: 'warning' }), true);
  assert.equal(meetsMinimum({ minSeverity: 'critical' }, { severity: 'warning', state: 'resolved' }), false);
  assert.equal(meetsMinimum({ minSeverity: 'critical' }, { severity: 'critical', state: 'resolved' }), true);
  // An unknown severity is treated as critical, so it is never silently dropped.
  assert.equal(meetsMinimum({ minSeverity: 'critical' }, { severity: 'odd' }), true);
});

test('ntfy delivery posts JSON with the topic to the server root; a URL without a topic rejects', async () => {
  const got = [];
  const server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { got.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(b) }); res.end('{}'); }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    await postWebhook({ url: `${base}/lab-alerts`, flavor: 'ntfy', authHeader: 'Authorization', authValue: 'Bearer tk_x' }, ev);
    assert.equal(got[0].path, '/');
    assert.equal(got[0].auth, 'Bearer tk_x');
    assert.equal(got[0].body.topic, 'lab-alerts');
    await assert.rejects(postWebhook({ url: `${base}/`, flavor: 'ntfy' }, ev), /must end with the topic/);
  } finally { server.close(); }
});
