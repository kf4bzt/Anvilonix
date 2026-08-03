import test from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, isOutdated, hasVersionMismatch } from '../lib/updateCheck.js';

test('compareVersions orders MAJOR.MINOR[.PATCH] strings numerically, not lexically', () => {
  assert.equal(compareVersions('6.9', '6.10'), -1); // lexical would say 6.9 > 6.10 — must not
  assert.equal(compareVersions('6.10', '6.9'), 1);
  assert.equal(compareVersions('6.3', '6.3'), 0);
  assert.equal(compareVersions('6.3.1', '6.3'), 1);
  assert.equal(compareVersions('5.21', '6.0'), -1);
});

test('isOutdated is true only when current is strictly behind latest', () => {
  assert.equal(isOutdated('6.3', '6.5'), true);
  assert.equal(isOutdated('6.5', '6.5'), false);
  assert.equal(isOutdated('6.6', '6.5'), false);
  assert.equal(isOutdated('', '6.5'), false); // unknown current -> can't claim outdated
  assert.equal(isOutdated('6.3', ''), false); // unknown latest -> can't claim outdated
});

test('hasVersionMismatch is true only when members disagree', () => {
  assert.equal(hasVersionMismatch({ a: '6.3', b: '6.3' }), false);
  assert.equal(hasVersionMismatch({ a: '6.3', b: '6.2' }), true);
  assert.equal(hasVersionMismatch({ a: '6.3' }), false); // single member can't mismatch
  assert.equal(hasVersionMismatch({}), false);
});
