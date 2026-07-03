import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

test('POST /api/folders with a valid existing directory → 201 and appears in GET', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-folder-'));
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);

  const res = await agent.post('/api/folders').send({ label: 'My Folder', path: dir });
  assert.equal(res.status, 201);
  assert.equal(res.body.label, 'My Folder');
  assert.ok(res.body.id);

  const list = await agent.get('/api/folders');
  assert.ok(list.body.some((f) => f.id === res.body.id && f.label === 'My Folder'));
});

test('POST /api/folders with a non-existent path → 400', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);

  const res = await agent.post('/api/folders').send({ label: 'Bad', path: '/no/such/path/at/all' });
  assert.equal(res.status, 400);
});

test('DELETE /api/folders/:id removes the folder → 200', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'acp-folder-'));
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);

  const created = await agent.post('/api/folders').send({ label: 'Temp', path: dir });
  assert.equal(created.status, 201);
  const { id } = created.body;

  const del = await agent.delete(`/api/folders/${id}`);
  assert.equal(del.status, 200);
  assert.equal(del.body.ok, true);

  const list = await agent.get('/api/folders');
  assert.ok(!list.body.some((f) => f.id === id));
});

test('DELETE /api/folders/default → 400', async () => {
  const { app } = await makeApp();
  const agent = await loggedInAgent(app);

  const res = await agent.delete('/api/folders/default');
  assert.equal(res.status, 400);
});
