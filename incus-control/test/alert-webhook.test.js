import test from 'node:test';
import assert from 'node:assert/strict';
import { formatWebhook } from '../lib/alertWebhook.js';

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
