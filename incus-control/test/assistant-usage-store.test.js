import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantUsageStore } from '../lib/assistantUsageStore.js';

async function store() {
  const dir = await mkdtemp(join(tmpdir(), 'usage-'));
  return createAssistantUsageStore(join(dir, 'usage.json'));
}

test('snapshot on an empty store returns zeroed totals, no providers, no history', async () => {
  const s = await store();
  assert.deepEqual(await s.snapshot(), { totals: { inputTokens: 0, outputTokens: 0, turns: 0 }, byProvider: {}, history: [] });
});

test('recordTurn accumulates totals overall and per-provider across multiple calls', async () => {
  const s = await store();
  await s.recordTurn({ at: 't1', userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 100, outputTokens: 20 });
  await s.recordTurn({ at: 't2', userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 50, outputTokens: 10 });
  await s.recordTurn({ at: 't3', userId: 'u1', provider: 'openai', model: 'gpt', inputTokens: 30, outputTokens: 5 });
  const snap = await s.snapshot();
  assert.deepEqual(snap.totals, { inputTokens: 180, outputTokens: 35, turns: 3 });
  assert.deepEqual(snap.byProvider.anthropic, { inputTokens: 150, outputTokens: 30, turns: 2 });
  assert.deepEqual(snap.byProvider.openai, { inputTokens: 30, outputTokens: 5, turns: 1 });
});

test('recordTurn defaults missing token counts to 0 (e.g. a provider that never reported usage for that turn)', async () => {
  const s = await store();
  await s.recordTurn({ at: 't1', userId: 'u1', provider: 'ollama', model: 'llama3.1' });
  const snap = await s.snapshot();
  assert.deepEqual(snap.totals, { inputTokens: 0, outputTokens: 0, turns: 1 });
  assert.deepEqual(snap.byProvider.ollama, { inputTokens: 0, outputTokens: 0, turns: 1 });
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
  assert.deepEqual(await s.snapshot(), { totals: { inputTokens: 0, outputTokens: 0, turns: 0 }, byProvider: {}, history: [] });
});
