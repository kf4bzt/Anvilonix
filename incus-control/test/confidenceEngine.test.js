import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateInfrastructureConfidence, calculateWorkloadConfidence, detectPlacementSkew, labelFor } from '../lib/confidenceEngine.js';

const healthyHost = { cpuThreads: 8, memoryTotal: 16_000, memoryUsed: 4_000, pools: [{ total: 1000, used: 300 }] };

test('confidence is deterministic and explains every category', () => {
  const now = Date.parse('2026-07-27T12:00:00Z');
  const result = calculateWorkloadConfidence({
    instance: { name: 'web-01', status: 'Running', ipv4: '10.0.0.10', cpuPct: 12, memory: 1000 },
    snapshots: [{ created_at: '2026-07-27T06:00:00Z' }],
    host: healthyHost,
    now,
  });
  assert.equal(result.factors.length, 8);
  assert.equal(result.score, 92);
  assert.equal(result.label, 'Excellent');
  // offsiteBackup (undetermined here — no offsiteBackup input given) outranks
  // maintenance: same potentialGain (4), but offsiteBackup's default priority
  // is 'high' vs maintenance's 'low'.
  assert.equal(result.recommendations[0].category, 'Off-site backup');
});

test('missing on-source recovery point creates a clear deduction and recommendation', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost });
  const recovery = result.factors.find((factor) => factor.key === 'recovery');
  assert.equal(recovery.earned, 0);
  assert.match(recovery.reason, /No on-source recovery point/);
  assert.match(recovery.recommendation, /Create a snapshot/);
});

test('offsiteBackup factor: undetermined (no Anvilonix integration data) earns partial credit, unavailable', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost });
  const offsite = result.factors.find((f) => f.key === 'offsiteBackup');
  assert.equal(offsite.earned, 6);
  assert.equal(offsite.maximum, 10);
  assert.equal(offsite.available, false);
  assert.match(offsite.reason, /could not be determined/);
});

test('offsiteBackup factor: not configured earns zero, and is marked available (a known fact, not missing telemetry)', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, offsiteBackup: { configured: false, lastRun: null } });
  const offsite = result.factors.find((f) => f.key === 'offsiteBackup');
  assert.equal(offsite.earned, 0);
  assert.equal(offsite.available, true);
  assert.match(offsite.reason, /No off-site backup schedule is configured/);
});

test('offsiteBackup factor: configured but never run yet earns half credit', () => {
  const result = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, offsiteBackup: { configured: true, lastRun: null } });
  const offsite = result.factors.find((f) => f.key === 'offsiteBackup');
  assert.equal(offsite.earned, 5);
  assert.match(offsite.reason, /has not run yet/);
});

test('offsiteBackup factor: a failed remote copy earns near-zero credit even though the local run succeeded', () => {
  const result = calculateWorkloadConfidence({
    instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost,
    offsiteBackup: { configured: true, lastRun: { status: 'success', remoteStatus: 'failed', remoteError: 'garage unreachable', finishedAt: '2026-07-27T11:00:00Z' } },
  });
  const offsite = result.factors.find((f) => f.key === 'offsiteBackup');
  assert.equal(offsite.earned, 2);
  assert.match(offsite.reason, /off-site backup copy failed/);
  assert.match(offsite.reason, /garage unreachable/);
});

test('offsiteBackup factor: a fresh successful off-site backup earns full credit', () => {
  const now = Date.parse('2026-07-27T12:00:00Z');
  const result = calculateWorkloadConfidence({
    instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, now,
    offsiteBackup: { configured: true, lastRun: { status: 'success', remoteStatus: 'success', finishedAt: '2026-07-27T06:00:00Z' } },
  });
  const offsite = result.factors.find((f) => f.key === 'offsiteBackup');
  assert.equal(offsite.earned, 10);
  assert.equal(offsite.available, true);
});

test('offsiteBackup factor: an aging successful off-site backup loses credit in tiers, same shape as recovery', () => {
  const now = Date.parse('2026-07-27T12:00:00Z');
  const weekOld = calculateWorkloadConfidence({
    instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, now,
    offsiteBackup: { configured: true, lastRun: { status: 'success', remoteStatus: 'success', finishedAt: '2026-07-22T06:00:00Z' } },
  });
  const monthOld = calculateWorkloadConfidence({
    instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, now,
    offsiteBackup: { configured: true, lastRun: { status: 'success', remoteStatus: 'success', finishedAt: '2026-07-10T06:00:00Z' } },
  });
  assert.equal(weekOld.factors.find((f) => f.key === 'offsiteBackup').earned, 8);
  assert.equal(monthOld.factors.find((f) => f.key === 'offsiteBackup').earned, 5);
});

test('infrastructure confidence averages workloads and prioritizes gains', () => {
  const one = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, snapshots: [] });
  const two = calculateWorkloadConfidence({ instance: { status: 'Stopped' }, host: healthyHost, snapshots: [] });
  const result = calculateInfrastructureConfidence([{ name: 'one', confidence: one }, { name: 'two', confidence: two }]);
  assert.equal(result.workloadCount, 2);
  assert.ok(result.score > 0 && result.score < 100);
  // Missing on-source recovery (gain 10, the full recovery weight) is a full
  // miss on both workloads, so it's 'critical' priority and outranks
  // everything else (offsiteBackup/maintenance gain 4, state gain 8 on 'two').
  assert.equal(result.recommendations[0].potentialGain, 10);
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

test('detectPlacementSkew: null for a standalone server (fewer than 2 members)', () => {
  assert.equal(detectPlacementSkew({ instances: [{ host: 'node-a' }], memberNames: ['node-a'] }), null);
  assert.equal(detectPlacementSkew({ instances: [{ host: 'node-a' }], memberNames: [] }), null);
});

test('detectPlacementSkew: null when instances are already spread across more than one member', () => {
  const risk = detectPlacementSkew({ instances: [{ host: 'node-a' }, { host: 'node-b' }], memberNames: ['node-a', 'node-b', 'node-c'] });
  assert.equal(risk, null);
});

test('detectPlacementSkew: null when there are no instances to place', () => {
  assert.equal(detectPlacementSkew({ instances: [], memberNames: ['node-a', 'node-b'] }), null);
});

test('detectPlacementSkew: flags every instance piled on one member of a multi-member cluster', () => {
  const risk = detectPlacementSkew({
    instances: [{ host: 'node-a' }, { host: 'node-a' }, { host: 'node-a' }],
    memberNames: ['node-a', 'node-b', 'node-c'],
  });
  assert.equal(risk.member, 'node-a');
  assert.equal(risk.instanceCount, 3);
  assert.deepEqual(risk.idleMembers.sort(), ['node-b', 'node-c']);
  assert.match(risk.message, /All 3 instances.*node-a/);
  assert.match(risk.message, /node-b/);
  assert.match(risk.message, /node-c/);
});

test('detectPlacementSkew: ignores instances not attributed to a known member (e.g. host fell back to the server name)', () => {
  const risk = detectPlacementSkew({ instances: [{ host: 'tardis-lab' }], memberNames: ['node-a', 'node-b'] });
  assert.equal(risk, null);
});

test('calculateInfrastructureConfidence: placementRisk passes through and defaults to null, never affects the score', () => {
  const one = calculateWorkloadConfidence({ instance: { status: 'Running', ipv4: '10.0.0.2' }, host: healthyHost, snapshots: [] });
  const withoutRisk = calculateInfrastructureConfidence([{ name: 'one', confidence: one }]);
  assert.equal(withoutRisk.placementRisk, null);
  const risk = detectPlacementSkew({ instances: [{ host: 'node-a' }], memberNames: ['node-a', 'node-b'] });
  const withRisk = calculateInfrastructureConfidence([{ name: 'one', confidence: one }], risk);
  assert.deepEqual(withRisk.placementRisk, risk);
  assert.equal(withRisk.score, withoutRisk.score);
});

test('labelFor: maps score thresholds to Excellent/Good/Needs attention/At risk', () => {
  assert.equal(labelFor(100), 'Excellent');
  assert.equal(labelFor(90), 'Excellent');
  assert.equal(labelFor(89), 'Good');
  assert.equal(labelFor(75), 'Good');
  assert.equal(labelFor(74), 'Needs attention');
  assert.equal(labelFor(55), 'Needs attention');
  assert.equal(labelFor(54), 'At risk');
  assert.equal(labelFor(0), 'At risk');
});
