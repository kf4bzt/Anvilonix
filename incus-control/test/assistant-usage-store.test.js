import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantUsageStore } from '../lib/assistantUsageStore.js';

const ZERO_TOTAL = { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, turns: 0 };

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'usage-'));
  return createAssistantUsageStore(join(dir, 'usage.json'));
}

test('snapshot on an empty store returns zeroed totals, no providers, no history', async () => {
  const s = await store();
  assert.deepEqual(await s.snapshot(), { totals: { ...ZERO_TOTAL }, byProvider: {}, history: [] });
});

test('recordTurn accumulates totals overall and per-provider across multiple calls', async () => {
  const s = await store();
  await s.recordTurn({ at: 't1', userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 100, outputTokens: 20, cacheWriteTokens: 40, cacheReadTokens: 0 });
  await s.recordTurn({ at: 't2', userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 50, outputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 40 });
  await s.recordTurn({ at: 't3', userId: 'u1', provider: 'openai', model: 'gpt', inputTokens: 30, outputTokens: 5 });
  const snap = await s.snapshot();
  assert.deepEqual(snap.totals, { inputTokens: 180, outputTokens: 35, cacheWriteTokens: 40, cacheReadTokens: 40, turns: 3 });
  assert.deepEqual(snap.byProvider.anthropic, { inputTokens: 150, outputTokens: 30, cacheWriteTokens: 40, cacheReadTokens: 40, turns: 2 });
  assert.deepEqual(snap.byProvider.openai, { inputTokens: 30, outputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0, turns: 1 });
});

test('recordTurn defaults missing token counts to 0 (e.g. a provider that never reported usage for that turn)', async () => {
  const s = await store();
  await s.recordTurn({ at: 't1', userId: 'u1', provider: 'ollama', model: 'llama3.1' });
  const snap = await s.snapshot();
  assert.deepEqual(snap.totals, { ...ZERO_TOTAL, turns: 1 });
  assert.deepEqual(snap.byProvider.ollama, { ...ZERO_TOTAL, turns: 1 });
});

test('a totals/byProvider object persisted before cacheWriteTokens/cacheReadTokens existed is normalized on read, not left with undefined fields', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'usage-'));
  const path = join(dir, 'usage.json');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path, JSON.stringify({
    totals: { inputTokens: 100, outputTokens: 20, turns: 1 },
    byProvider: { anthropic: { inputTokens: 100, outputTokens: 20, turns: 1 } },
    history: [],
  }));
  const s = createAssistantUsageStore(path);
  const before = await s.snapshot();
  assert.deepEqual(before.totals, { inputTokens: 100, outputTokens: 20, cacheWriteTokens: 0, cacheReadTokens: 0, turns: 1 });
  // A subsequent recordTurn must add to the pre-existing legacy totals, not produce NaN.
  await s.recordTurn({ at: 't2', userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 10, outputTokens: 2, cacheWriteTokens: 5, cacheReadTokens: 3 });
  const after = await s.snapshot();
  assert.deepEqual(after.totals, { inputTokens: 110, outputTokens: 22, cacheWriteTokens: 5, cacheReadTokens: 3, turns: 2 });
});

test('history is newest-first and capped at 500 entries', async () => {
  const s = await store();
  for (let i = 0; i < 505; i += 1) await s.recordTurn({ at: `t${i}`, userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 1, outputTokens: 1 });
  const snap = await s.snapshot();
  assert.equal(snap.history.length, 500);
  assert.equal(snap.history[0].at, 't504'); // most recent first
  assert.equal(snap.totals.turns, 505); // totals aren't capped, only history
});

test('reset zeroes totals, byProvider, and history', async () => {
  const s = await store();
  await s.recordTurn({ at: 't1', userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 100, outputTokens: 20 });
  await s.reset();
  assert.deepEqual(await s.snapshot(), { totals: { ...ZERO_TOTAL }, byProvider: {}, history: [] });
});
