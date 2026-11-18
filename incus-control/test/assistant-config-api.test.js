import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { assistantConfigRoutes } from '../routes/assistantConfig.js';
import { WRITE_TOOL_KINDS } from '../lib/assistantDirective.js';
import { createAssistantConfigStore } from '../lib/assistantConfigStore.js';
import { createAssistantUsageStore } from '../lib/assistantUsageStore.js';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Minimal harness: a real assistantConfigStore, a fake session-role middleware,
// and an injected createAssistantFn so no real network call is ever made.
//
// This codebase's real auth (auth/auth.js requireRole) reads a FLAT
// `req.session.role` (see routes/auth.js: `req.session = { userId, username,
// role }` set by cookie-session, not express-session, and not nested under
// `req.session.user`). The brief's draft harness assumed `req.session.user.role`
// via express-session, which doesn't match this codebase (express-session isn't
// even a dependency here — cookie-session is) and would have made the
// requireRole('admin') check exercise a middleware shape that doesn't exist in
// production, silently testing nothing. Fixed to match reality: a plain
// synchronous middleware sets `req.session = { username: 'tester', role }`
// directly on each request (no cookie signing needed since every test call in
// this file uses `request(app)` fresh, never a persistent `request.agent`).
async function harness({ backupSecret = 'test-secret', createAssistantFn, role = 'admin' } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'icp-assistant-cfg-api-'));
  const store = createAssistantConfigStore(join(dir, 'assistant-config.json'));
  const usageStore = createAssistantUsageStore(join(dir, 'assistant-usage.json'));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { username: 'tester', role }; next(); });
  app.use(assistantConfigRoutes({ getAssistantConfigStore: () => store, getBackupSecret: () => backupSecret, getAssistantUsageStore: () => usageStore, ...(createAssistantFn ? { createAssistantFn } : {}) }));
  return { app, store, usageStore };
}

test('non-admin is forbidden', async () => {
  const { app } = await harness({ role: 'operator' });
  const res = await request(app).get('/api/assistant/config');
  assert.equal(res.status, 403);
});

test('GET reflects an unconfigured store', async () => {
  const { app } = await harness();
  const res = await request(app).get('/api/assistant/config');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { provider: '', baseUrl: '', model: '', hasCredential: false, disabledActions: [], pricePerMillionInputTokens: null, pricePerMillionOutputTokens: null, availableActions: WRITE_TOOL_KINDS });
});

test('PUT rejects an invalid provider', async () => {
  const { app } = await harness();
  const res = await request(app).put('/api/assistant/config').send({ provider: 'not-a-real-provider' });
  assert.equal(res.status, 400);
});

test('PUT with an apiKey but no BACKUP_SECRET returns 501', async () => {
  const { app } = await harness({ backupSecret: '' });
  const res = await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-test' });
  assert.equal(res.status, 501);
});

test('PUT for ollama (baseUrl only, no apiKey) never requires BACKUP_SECRET', async () => {
  const { app } = await harness({ backupSecret: '' });
  const res = await request(app).put('/api/assistant/config').send({ provider: 'ollama', baseUrl: 'http://ollama.local:11434' });
  assert.equal(res.status, 200);
  assert.equal(res.body.hasCredential, false);
});

test('PUT accepts openrouter as a valid provider', async () => {
  const { app } = await harness();
  const res = await request(app).put('/api/assistant/config').send({ provider: 'openrouter', apiKey: 'sk-or-test' });
  assert.equal(res.status, 200);
  assert.equal(res.body.provider, 'openrouter');
  assert.equal(res.body.hasCredential, true);
});

test('POST test-connection for openrouter requires an apiKey, same as anthropic/openai/gemini (not baseUrl-only like ollama)', async () => {
  const { app } = await harness();
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'openrouter' });
  assert.equal(res.status, 400);
});

test('PUT with an apiKey encrypts it, and the response never leaks the raw key', async () => {
  const { app } = await harness();
  const res = await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-super-secret' });
  assert.equal(res.status, 200);
  assert.equal(res.body.hasCredential, true);
  assert.equal(JSON.stringify(res.body).includes('sk-super-secret'), false);
});

test('PUT omitting apiKey on a subsequent save preserves the previously stored credential', async () => {
  const { app, store } = await harness();
  await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-super-secret' });
  const before = (await store.getConfig()).credentialEnc;
  const res = await request(app).put('/api/assistant/config').send({ provider: 'anthropic', model: 'claude-x' });
  assert.equal(res.status, 200);
  assert.equal(res.body.hasCredential, true);
  const after = (await store.getConfig()).credentialEnc;
  assert.deepEqual(after, before);
});

test('DELETE clears the stored config', async () => {
  const { app } = await harness();
  await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-x' });
  const del = await request(app).delete('/api/assistant/config');
  assert.equal(del.status, 200);
  const get = await request(app).get('/api/assistant/config');
  assert.deepEqual(get.body, { provider: '', baseUrl: '', model: '', hasCredential: false, disabledActions: [], pricePerMillionInputTokens: null, pricePerMillionOutputTokens: null, availableActions: WRITE_TOOL_KINDS });
});

test('POST test-connection succeeds with a submitted apiKey via the injected fake', async () => {
  const calls = [];
  const createAssistantFn = (opts) => { calls.push(opts); return { enabled: true, explainText: async () => 'ok' }; };
  const { app } = await harness({ createAssistantFn });
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic', apiKey: 'sk-test', baseUrl: '', model: 'claude-x' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.equal(calls[0].apiKey, 'sk-test');
  assert.equal(calls[0].model, 'claude-x');
});

test('POST test-connection surfaces an exposed provider error', async () => {
  const createAssistantFn = () => ({ enabled: true, explainText: async () => { const e = new Error('invalid x-api-key'); e.statusCode = 401; e.expose = true; throw e; } });
  const { app } = await harness({ createAssistantFn });
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic', apiKey: 'sk-bad' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: false, error: 'invalid x-api-key' });
});

test('POST test-connection masks a non-exposed error', async () => {
  const createAssistantFn = () => ({ enabled: true, explainText: async () => { throw new Error('ECONNREFUSED'); } });
  const { app } = await harness({ createAssistantFn });
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic', apiKey: 'sk-x' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: false, error: 'connection test failed' });
});

test('POST test-connection with no apiKey and none stored returns 400', async () => {
  const { app } = await harness();
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic' });
  assert.equal(res.status, 400);
});

test('POST test-connection with no apiKey falls back to the stored, decrypted credential for the same provider', async () => {
  const calls = [];
  const createAssistantFn = (opts) => { calls.push(opts); return { enabled: true, explainText: async () => 'ok' }; };
  const { app } = await harness({ createAssistantFn });
  await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-stored' });
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'anthropic' });
  assert.equal(res.status, 200);
  assert.equal(calls[0].apiKey, 'sk-stored');
});

test('POST test-connection rejects an invalid provider', async () => {
  const { app } = await harness();
  const res = await request(app).post('/api/assistant/config/test').send({ provider: 'not-a-real-provider', apiKey: 'x' });
  assert.equal(res.status, 400);
});

test('PUT policy is forbidden for non-admins', async () => {
  const { app } = await harness({ role: 'operator' });
  const res = await request(app).put('/api/assistant/policy').send({ disabledActions: ['delete_instance'] });
  assert.equal(res.status, 403);
});

test('PUT policy rejects a non-array or an unknown tool kind', async () => {
  const { app } = await harness();
  const notArray = await request(app).put('/api/assistant/policy').send({ disabledActions: 'delete_instance' });
  assert.equal(notArray.status, 400);
  const unknownKind = await request(app).put('/api/assistant/policy').send({ disabledActions: ['nuke_the_fleet'] });
  assert.equal(unknownKind.status, 400);
});

test('PUT policy stores and dedupes disabledActions, without touching provider fields', async () => {
  const { app } = await harness();
  await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-x', model: 'claude-x' });
  const res = await request(app).put('/api/assistant/policy').send({ disabledActions: ['delete_instance', 'delete_instance', 'create_network'] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.disabledActions.sort(), ['create_network', 'delete_instance']);
  const get = await request(app).get('/api/assistant/config');
  assert.equal(get.body.provider, 'anthropic');
  assert.equal(get.body.model, 'claude-x');
  assert.deepEqual(get.body.disabledActions.sort(), ['create_network', 'delete_instance']);
});

test('PUT sets token pricing, round-tripped through GET, without disturbing other fields', async () => {
  const { app } = await harness();
  await request(app).put('/api/assistant/config').send({ provider: 'anthropic', apiKey: 'sk-x' });
  const res = await request(app).put('/api/assistant/config').send({ provider: 'anthropic', pricePerMillionInputTokens: 3, pricePerMillionOutputTokens: 15 });
  assert.equal(res.status, 200);
  assert.equal(res.body.pricePerMillionInputTokens, 3);
  assert.equal(res.body.pricePerMillionOutputTokens, 15);
  const get = await request(app).get('/api/assistant/config');
  assert.equal(get.body.pricePerMillionInputTokens, 3);
  assert.equal(get.body.pricePerMillionOutputTokens, 15);
  assert.equal(get.body.hasCredential, true); // untouched by the pricing-only PUT
});

test('PUT rejects a negative or non-numeric price', async () => {
  const { app } = await harness();
  const neg = await request(app).put('/api/assistant/config').send({ provider: '', pricePerMillionInputTokens: -1 });
  assert.equal(neg.status, 400);
  const nan = await request(app).put('/api/assistant/config').send({ provider: '', pricePerMillionOutputTokens: 'abc' });
  assert.equal(nan.status, 400);
});

test('PUT can clear a previously set price back to null', async () => {
  const { app } = await harness();
  await request(app).put('/api/assistant/config').send({ provider: '', pricePerMillionInputTokens: 3 });
  const res = await request(app).put('/api/assistant/config').send({ provider: '', pricePerMillionInputTokens: null });
  assert.equal(res.status, 200);
  assert.equal(res.body.pricePerMillionInputTokens, null);
});

test('GET /api/assistant/usage reflects an empty store with no cost estimate when pricing is unset', async () => {
  const { app } = await harness();
  const res = await request(app).get('/api/assistant/usage');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.totals, { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, turns: 0, estimatedCostUsd: null });
  assert.deepEqual(res.body.byProvider, {});
  assert.deepEqual(res.body.history, []);
});

test('GET /api/assistant/usage computes an estimated cost once pricing is configured', async () => {
  const { app, usageStore } = await harness();
  await request(app).put('/api/assistant/config').send({ provider: '', pricePerMillionInputTokens: 3, pricePerMillionOutputTokens: 15 });
  await usageStore.recordTurn({ at: 't1', userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 1_000_000, outputTokens: 1_000_000 });
  const res = await request(app).get('/api/assistant/usage');
  assert.equal(res.status, 200);
  assert.equal(res.body.totals.estimatedCostUsd, 18); // 1M * $3/1M + 1M * $15/1M
  assert.equal(res.body.byProvider.anthropic.estimatedCostUsd, 18);
});

// Anthropic's own published cache multipliers relative to the base input price — see
// routes/assistantConfig.js's costOf() comment for why 1.25x/0.1x specifically.
test('GET /api/assistant/usage applies Anthropic\'s cache write/read multipliers to the base input price', async () => {
  const { app, usageStore } = await harness();
  await request(app).put('/api/assistant/config').send({ provider: '', pricePerMillionInputTokens: 3, pricePerMillionOutputTokens: 15 });
  await usageStore.recordTurn({ at: 't1', userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 0, outputTokens: 0, cacheWriteTokens: 1_000_000, cacheReadTokens: 1_000_000 });
  const res = await request(app).get('/api/assistant/usage');
  assert.equal(res.status, 200);
  assert.equal(res.body.totals.estimatedCostUsd, 3.75 + 0.3); // 1M * $3/1M * 1.25 (write) + 1M * $3/1M * 0.1 (read)
  assert.equal(res.body.byProvider.anthropic.estimatedCostUsd, 3.75 + 0.3);
});

test('POST /api/assistant/usage/reset zeroes the usage store', async () => {
  const { app, usageStore } = await harness();
  await usageStore.recordTurn({ at: 't1', userId: 'u1', provider: 'anthropic', model: 'claude', inputTokens: 10, outputTokens: 5 });
  const res = await request(app).post('/api/assistant/usage/reset');
  assert.equal(res.status, 200);
  const get = await request(app).get('/api/assistant/usage');
  assert.deepEqual(get.body.totals, { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, turns: 0, estimatedCostUsd: null });
});

test('usage endpoints are admin-only', async () => {
  const { app } = await harness({ role: 'operator' });
  assert.equal((await request(app).get('/api/assistant/usage')).status, 403);
  assert.equal((await request(app).post('/api/assistant/usage/reset')).status, 403);
});
