import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidInstanceName, isValidMemberName } from '../lib/validate.js';

test('isValidInstanceName requires a leading letter', () => {
  assert.equal(isValidInstanceName('web-01'), true);
  assert.equal(isValidInstanceName('3node'), false); // instances must start with a letter
  assert.equal(isValidInstanceName('bad name'), false);
  assert.equal(isValidInstanceName(''), false);
});

test('isValidMemberName allows a leading digit (RFC-1123 hostnames)', () => {
  assert.equal(isValidMemberName('node-a'), true);
  assert.equal(isValidMemberName('3node'), true); // cluster members may start with a digit
  assert.equal(isValidMemberName('bad name'), false);
  assert.equal(isValidMemberName('has_underscore'), false);
  assert.equal(isValidMemberName(''), false);
});
