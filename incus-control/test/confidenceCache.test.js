import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceCache } from '../lib/confidenceCache.js';

test('get returns null for a server that has never been set', () => {
  const cache = createConfidenceCache();
  assert.equal(cache.get('unknown'), null);
});

test('set stores score/label and stamps evaluatedAt from the injected clock', () => {
  const cache = createConfidenceCache(() => Date.parse('2026-01-01T00:00:00Z'));
  cache.set('s1', { score: 88, label: 'Good' });
  assert.deepEqual(cache.get('s1'), { score: 88, label: 'Good', evaluatedAt: '2026-01-01T00:00:00.000Z' });
});

test('a later set for the same server overwrites the earlier one', () => {
  let now = Date.parse('2026-01-01T00:00:00Z');
  const cache = createConfidenceCache(() => now);
  cache.set('s1', { score: 50, label: 'At risk' });
  now = Date.parse('2026-01-01T01:00:00Z');
  cache.set('s1', { score: 95, label: 'Excellent' });
  assert.deepEqual(cache.get('s1'), { score: 95, label: 'Excellent', evaluatedAt: '2026-01-01T01:00:00.000Z' });
});

test('all() returns every cached server keyed by id, independent of one another', () => {
  const cache = createConfidenceCache(() => Date.parse('2026-01-01T00:00:00Z'));
  cache.set('s1', { score: 88, label: 'Good' });
  cache.set('s2', { score: 40, label: 'At risk' });
  const all = cache.all();
  assert.equal(Object.keys(all).length, 2);
  assert.equal(all.s1.score, 88);
  assert.equal(all.s2.score, 40);
});
