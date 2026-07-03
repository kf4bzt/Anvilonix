import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLineSplitter } from '../lib/lineSplitter.js';

test('splits across chunk boundaries and flushes remainder', () => {
  const lines = [];
  const s = createLineSplitter((l) => lines.push(l));
  s.push('hel'); s.push('lo\nwor'); s.push('ld\n'); s.push('tail');
  assert.deepEqual(lines, ['hello', 'world']);
  s.flush();
  assert.deepEqual(lines, ['hello', 'world', 'tail']);
});
