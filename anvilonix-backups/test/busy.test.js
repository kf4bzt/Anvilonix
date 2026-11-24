import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from './_agent.js';

// The GitOps poller asks this (through docker compose exec) before recreating the container.
test('busy: work started by this engine, or a recovery import; older unfinished runs do not count', async (t) => {
  const { app, appLocals } = await makeApp();
  const store = appLocals.backupStore;
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); }); t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/internal/busy`;
  const get = async () => (await fetch(url)).json();
  assert.deepEqual(await get(), { busy: false, runs: [], restores: 0 });
  await store.recordRun({ sourceId: 'src', instance: 'old', startedAt: '2000-01-01T00:00:00Z', status: 'running', bytes: 0, name: '' });
  assert.equal((await get()).busy, false, 'a run from before this engine started is not in progress here');
  const startedAt = new Date(Date.now() + 1000).toISOString();
  await store.recordRun({ sourceId: 'src', instance: 'gitlab', startedAt, status: 'running', bytes: 0, name: '' });
  assert.deepEqual(await get(), { busy: true, runs: [{ instance: 'gitlab', status: 'running', startedAt }], restores: 0 });
});
