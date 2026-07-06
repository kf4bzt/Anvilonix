import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets } from '../lib/redact.js';

test('masks each secret occurrence', () => {
  const out = redactSecrets('url=https://hooks/abc123 secret=topsecretvalue', ['https://hooks/abc123', 'topsecretvalue']);
  assert.equal(out, 'url=*** secret=***');
});

test('ignores empty/short secrets, masks >=4-char secrets, coerces non-strings', () => {
  assert.equal(redactSecrets('keep me', ['', null, 'ab']), 'keep me');            // empty/null/short(<4) ignored
  assert.equal(redactSecrets('token=abcd1234 done', ['abcd1234']), 'token=*** done'); // >=4 masked
  assert.equal(redactSecrets(99887766, ['8877']), '99***66');                     // non-string coerced, >=4 masked
});
