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
