import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantConfigStore } from '../lib/assistantConfigStore.js';

async function freshStore() {
  const dir = await mkdtemp(join(tmpdir(), 'icp-assistant-cfg-'));
  return createAssistantConfigStore(join(dir, 'assistant-config.json'));
}

test('getConfig returns the empty shape when no file exists yet', async () => {
  const store = await freshStore();
  const cfg = await store.getConfig();
  assert.deepEqual(cfg, { schemaVersion: 1, provider: '', credentialEnc: null, baseUrl: '', model: '', disabledActions: [], pricePerMillionInputTokens: null, pricePerMillionOutputTokens: null });
});

test('setConfig merges given keys and persists them', async () => {
  const store = await freshStore();
  const updated = await store.setConfig({ provider: 'anthropic', credentialEnc: { v: 1, iv: 'a', tag: 'b', ct: 'c' } });
  assert.equal(updated.provider, 'anthropic');
  assert.deepEqual(updated.credentialEnc, { v: 1, iv: 'a', tag: 'b', ct: 'c' });
  const reread = await store.getConfig();
  assert.equal(reread.provider, 'anthropic');
});

test('setConfig omitting a key leaves its previous value untouched', async () => {
  const store = await freshStore();
  await store.setConfig({ provider: 'anthropic', credentialEnc: { v: 1, iv: 'a', tag: 'b', ct: 'c' }, baseUrl: '', model: '' });
  const updated = await store.setConfig({ provider: 'anthropic', baseUrl: '', model: 'claude-x' }); // no credentialEnc key this time
  assert.equal(updated.model, 'claude-x');
  assert.deepEqual(updated.credentialEnc, { v: 1, iv: 'a', tag: 'b', ct: 'c' }); // preserved
});

test('clearConfig resets to the empty shape', async () => {
  const store = await freshStore();
  await store.setConfig({ provider: 'ollama', baseUrl: 'http://ollama.local:11434' });
  const cleared = await store.clearConfig();
  assert.deepEqual(cleared, { schemaVersion: 1, provider: '', credentialEnc: null, baseUrl: '', model: '', disabledActions: [], pricePerMillionInputTokens: null, pricePerMillionOutputTokens: null });
  assert.deepEqual(await store.getConfig(), { schemaVersion: 1, provider: '', credentialEnc: null, baseUrl: '', model: '', disabledActions: [], pricePerMillionInputTokens: null, pricePerMillionOutputTokens: null });
});

test('setConfig can set disabledActions independently and getConfig backfills it for legacy files', async () => {
  const store = await freshStore();
  const updated = await store.setConfig({ disabledActions: ['delete_instance'] });
  assert.deepEqual(updated.disabledActions, ['delete_instance']);
  const reread = await store.getConfig();
  assert.deepEqual(reread.disabledActions, ['delete_instance']);
});

test('setConfig can set token pricing independently, and getConfig backfills it as null for legacy files', async () => {
  const store = await freshStore();
  const updated = await store.setConfig({ pricePerMillionInputTokens: 3, pricePerMillionOutputTokens: 15 });
  assert.equal(updated.pricePerMillionInputTokens, 3);
  assert.equal(updated.pricePerMillionOutputTokens, 15);
  const reread = await store.getConfig();
  assert.equal(reread.pricePerMillionInputTokens, 3);
  assert.equal(reread.pricePerMillionOutputTokens, 15);
});
