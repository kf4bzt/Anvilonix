import test from 'node:test';
import assert from 'node:assert/strict';
import { toPrune } from '../lib/backupRetention.js';

const DAY = 86400000;
const now = Date.UTC(2026, 0, 10);
const backups = [
  { name: 'b5', createdAt: new Date(now - 1 * DAY).toISOString() },
  { name: 'b4', createdAt: new Date(now - 3 * DAY).toISOString() },
  { name: 'b3', createdAt: new Date(now - 10 * DAY).toISOString() },
  { name: 'b2', createdAt: new Date(now - 20 * DAY).toISOString() },
  { name: 'b1', createdAt: new Date(now - 40 * DAY).toISOString() },
];

test('retention disabled (both zero) prunes nothing', () => {
  assert.deepEqual(toPrune(backups, { keepLast: 0, keepDays: 0 }, now), []);
});

test('keepLast keeps the N newest, prunes the rest', () => {
  assert.deepEqual(toPrune(backups, { keepLast: 2, keepDays: 0 }, now), ['b3', 'b2', 'b1']);
});

test('keepDays keeps anything newer than the cutoff', () => {
  assert.deepEqual(toPrune(backups, { keepLast: 0, keepDays: 5 }, now), ['b3', 'b2', 'b1']);
});

test('keepLast and keepDays combine (kept if either rule keeps it)', () => {
  assert.deepEqual(toPrune(backups, { keepLast: 1, keepDays: 5 }, now), ['b3', 'b2', 'b1']);
});

test('a backup with no createdAt yet (still creating) is never pruned', () => {
  const withPending = [{ name: 'pending', createdAt: '' }, ...backups];
  assert.ok(!toPrune(withPending, { keepLast: 1, keepDays: 0 }, now).includes('pending'));
});
