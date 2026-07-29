import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAlertStore } from '../lib/alertStore.js';

async function tmp() { const dir = await mkdtemp(join(tmpdir(), 'alert-')); return createAlertStore(join(dir, 'alerts.json')); }

test('defaults include all rules; updateConfig merges', async () => {
  const s = await tmp();
  const cfg = await s.getConfig();
  assert.equal(cfg.rules.storagePressure.thresholdPct, 85);
  const up = await s.updateConfig({ rules: { storagePressure: { enabled: true, thresholdPct: 90 } } });
  assert.equal(up.rules.storagePressure.thresholdPct, 90);
  assert.equal(up.rules.serverUnreachable.enabled, true); // untouched rule preserved
});

test('persistEvaluation sets active + prepends history + saves state; snapshot reads back', async () => {
  const s = await tmp();
  const a = { key: 's:x:', rule: 'x', serverId: 's', subject: '', severity: 'warning', title: 't', message: 'm', state: 'active', firstSeen: 'T', lastSeen: 'T' };
  await s.persistEvaluation({ active: { 's:x:': a }, historyAppend: [a], evaluatorState: { seenRunning: ['s:web'], lastRunCursor: 'r1' } });
  const snap = await s.snapshot();
  assert.equal(snap.active.length, 1);
  assert.equal(snap.history.length, 1);
  const inp = await s.getEvaluatorInputs();
  assert.deepEqual(inp.evaluatorState, { seenRunning: ['s:web'], lastRunCursor: 'r1' });
});

test('ack moves an active alert to resolved history', async () => {
  const s = await tmp();
  const a = { key: 's:x:', rule: 'x', serverId: 's', subject: '', severity: 'warning', title: 't', message: 'm', state: 'active', firstSeen: 'T', lastSeen: 'T' };
  await s.persistEvaluation({ active: { 's:x:': a }, historyAppend: [], evaluatorState: { seenRunning: [], lastRunCursor: null } });
  const ok = await s.ack('s:x:');
  assert.equal(ok, true);
  const snap = await s.snapshot();
  assert.equal(snap.active.length, 0);
  assert.equal(snap.history[0].state, 'resolved');
});
