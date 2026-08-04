import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateInfrastructureConfidence, calculateWorkloadConfidence } from '../lib/confidenceEngine.js';

const healthyHost = { cpuThreads: 8, memoryTotal: 16_000, memoryUsed: 4_000, pools: [{ total: 1000, used: 300 }] };

test('confidence is deterministic and explains every category', () => {
  const now = Date.parse('2026-07-27T12:00:00Z');
  const result = calculateWorkloadConfidence({
    instance: { name: 'web-01', status: 'Running', ipv4: '10.0.0.10', cpuPct: 12, memory: 1000 },
    snapshots: [{ created_at: '2026-07-27T06:00:00Z' }],
    host: healthyHost,
    now,
  });
  assert.equal(result.factors.length, 7);
  assert.equal(result.score, 96);
  assert.equal(result.label, 'Excellent');
  assert.equal(result.recommendations[0].category, 'Maintenance');
});

test('missing recovery point creates a clear deduction and recommendation', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost });
  const recovery = result.factors.find((factor) => factor.key === 'recovery');
  assert.equal(recovery.earned, 0);
  assert.match(recovery.reason, /No recovery point/);
  assert.match(recovery.recommendation, /Create a recovery point/);
});

test('infrastructure confidence averages workloads and prioritizes gains', () => {
  const one = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, snapshots: [] });
  const two = calculateWorkloadConfidence({ instance: { status: 'Stopped' }, host: healthyHost, snapshots: [] });
  const result = calculateInfrastructureConfidence([{ name: 'one', confidence: one }, { name: 'two', confidence: two }]);
  assert.equal(result.workloadCount, 2);
  assert.ok(result.score > 0 && result.score < 100);
  assert.equal(result.recommendations[0].potentialGain, 20);
});

test('maintenance factor with no guestUpdate argument is byte-identical to the pre-Phase-3 stub (protects the exact-score test above)', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost });
  const maintenance = result.factors.find((f) => f.key === 'maintenance');
  assert.deepEqual(maintenance, { key: 'maintenance', label: 'Maintenance', earned: 6, maximum: 10, reason: 'Guest maintenance telemetry is not yet connected; partial credit is used.', recommendation: 'Connect update and maintenance telemetry.', available: false });
});

test('maintenance factor: unavailable guestUpdate keeps the same 6/10 credit but a different reason', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: false, pending: null, os: '' } });
  const maintenance = result.factors.find((f) => f.key === 'maintenance');
  assert.equal(maintenance.earned, 6);
  assert.equal(maintenance.available, false);
  assert.match(maintenance.reason, /unavailable/i);
});

test('maintenance factor: zero pending updates earns full credit', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: true, pending: 0, os: 'apt' } });
  const maintenance = result.factors.find((f) => f.key === 'maintenance');
  assert.equal(maintenance.earned, 10);
  assert.equal(maintenance.available, true);
});

test('maintenance factor: pending updates scale credit down in tiers', () => {
  const low = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: true, pending: 3, os: 'apt' } });
  const mid = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: true, pending: 12, os: 'apt' } });
  const high = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, guestUpdate: { available: true, pending: 29, os: 'apt' } }); // real observed count from this cluster
  assert.equal(low.factors.find((f) => f.key === 'maintenance').earned, 8);
  assert.equal(mid.factors.find((f) => f.key === 'maintenance').earned, 6);
  assert.equal(high.factors.find((f) => f.key === 'maintenance').earned, 3);
});
