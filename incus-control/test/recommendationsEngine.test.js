import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkloadRecommendations, prioritizeInfrastructureRecommendations } from '../lib/recommendationsEngine.js';

test('recommendations are explainable and prioritized', () => {
  const recommendations = buildWorkloadRecommendations([
    { key: 'maintenance', label: 'Maintenance', earned: 6, maximum: 10, reason: 'Unknown.', recommendation: 'Connect telemetry.' },
    { key: 'recovery', label: 'Recovery', earned: 0, maximum: 20, reason: 'No point.', recommendation: 'Create a point.' },
  ], 'web-01');
  assert.equal(recommendations[0].signal, 'recovery');
  assert.equal(recommendations[0].potentialGain, 20);
  assert.equal(recommendations[0].priority, 'critical');
  assert.ok(recommendations[0].estimatedMinutes > 0);
  assert.equal(recommendations[0].workload, 'web-01');
});

test('infrastructure recommendations preserve highest priority first', () => {
  const result = prioritizeInfrastructureRecommendations([
    { name: 'a', confidence: { recommendations: [{ priority: 'low', potentialGain: 4, text: 'A' }] } },
    { name: 'b', confidence: { recommendations: [{ priority: 'high', potentialGain: 6, text: 'B' }] } },
  ]);
  assert.equal(result[0].workload, 'b');
});
