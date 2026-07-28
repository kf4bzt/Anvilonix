import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createOperationalStore } from '../lib/operationalStore.js';
import { validateConfig } from '../lib/config.js';

test('configuration validation rejects unsafe production settings', () => {
  assert.equal(validateConfig({ host: '', port: 70000, sessionSecret: 'short' }, { requireSecret: true }).valid, false);
  assert.equal(validateConfig({ host: '0.0.0.0', port: 8080, sessionSecret: 'x'.repeat(32), incus: {} }, { requireSecret: true }).valid, true);
});

test('recommendation lifecycle and audit records persist', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'incus-operations-'));
  const path = join(dir, 'operations.json');
  const store = createOperationalStore(path);
  await store.setRecommendationState({ serverId: 's1', username: 'admin', key: 'web:recovery', status: 'resolved' });
  await store.appendAudit({ type: 'recommendation', action: 'resolved', username: 'admin', outcome: 'success' });
  const reopened = createOperationalStore(path);
  const states = await reopened.listRecommendationStates({ serverId: 's1', username: 'admin' });
  assert.equal(states['web:recovery'].status, 'resolved');
  assert.equal((await reopened.listAudit()).length, 1);
  assert.match(await readFile(path, 'utf8'), /schemaVersion/);
});
