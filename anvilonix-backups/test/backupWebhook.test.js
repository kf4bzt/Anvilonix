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
