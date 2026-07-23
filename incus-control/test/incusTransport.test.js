import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFingerprint } from '../lib/incusTransport.js';

test('normalizeFingerprint lowercases and strips colons/whitespace', () => {
  assert.equal(normalizeFingerprint('AB:CD:EF'), 'abcdef');
  assert.equal(normalizeFingerprint('  ab cd ef '), 'abcdef');
  assert.equal(normalizeFingerprint(''), '');
});
