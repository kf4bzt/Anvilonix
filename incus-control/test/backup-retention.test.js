import test from 'node:test';
import assert from 'node:assert/strict';
import { toPrune } from '../lib/backupRetention.js';

const at = (iso) => ({ name: iso, createdAt: iso });
const now = Date.UTC(2026, 0, 10, 0, 0, 0);

test('disabled retention (0/0) prunes nothing', () => {
  assert.deepEqual(toPrune([at('2020-01-01T00:00:00Z')], { keepLast: 0, keepDays: 0 }, now), []);
});

test('keepLast keeps the N newest, deletes the rest', () => {
  const b = [at('2026-01-09T00:00:00Z'), at('2026-01-08T00:00:00Z'), at('2026-01-07T00:00:00Z')];
  assert.deepEqual(toPrune(b, { keepLast: 2, keepDays: 0 }, now), ['2026-01-07T00:00:00Z']);
});

test('keepDays keeps anything newer than the cutoff', () => {
  const b = [at('2026-01-09T00:00:00Z'), at('2026-01-01T00:00:00Z')];
  assert.deepEqual(toPrune(b, { keepLast: 0, keepDays: 3 }, now), ['2026-01-01T00:00:00Z']);
});

test('keepLast OR keepDays — a backup kept by either survives', () => {
  const b = [at('2026-01-09T00:00:00Z'), at('2026-01-08T00:00:00Z'), at('2026-01-01T00:00:00Z')];
  assert.deepEqual(toPrune(b, { keepLast: 1, keepDays: 3 }, now), ['2026-01-01T00:00:00Z']);
});

test('a still-creating backup (no createdAt) is never pruned', () => {
  const b = [{ name: 'creating', createdAt: '' }, at('2026-01-01T00:00:00Z')];
  assert.deepEqual(toPrune(b, { keepLast: 1, keepDays: 0 }, now), ['2026-01-01T00:00:00Z']);
});
