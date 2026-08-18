import test from 'node:test';
import assert from 'node:assert/strict';
import { createDashboardState } from '../public/dashboardState.js';

function snapshot(name, generatedAt) {
  return {
    generatedAt,
    instances: [{ name, status: 'Running' }],
    health: { cpuThreads: 8 },
    resources: { networks: 2, pools: 1, profiles: 3, localImages: 4 },
    confidence: { infrastructure: { score: 91 }, workloads: [{ name, confidence: { score: 89 } }] },
    recovery: { [name]: { snapshots: [{ name: 'safe' }], schedule: { schedule: '@daily' } } },
  };
}

test('selecting a server clears every prior dashboard field before a failed load', () => {
  const dashboard = createDashboardState();
  dashboard.selectServer('alpha');
  const alphaRequest = dashboard.beginRequest();
  dashboard.applySnapshot(alphaRequest, snapshot('alpha-vm', '2026-08-17T12:00:00.000Z'));

  dashboard.selectServer('bravo');
  assert.deepEqual(dashboard.current(), {
    serverId: 'bravo',
    generatedAt: null,
    instances: [],
    health: null,
    resources: { networks: 0, pools: 0, profiles: 0, localImages: 0 },
    confidence: { infrastructure: null, workloads: [] },
    recovery: {},
    error: null,
  });

  const failure = new Error('bravo is offline');
  const bravoRequest = dashboard.beginRequest();
  assert.equal(dashboard.applyFailure(bravoRequest, failure), true);
  assert.strictEqual(dashboard.current().error, failure);
  assert.deepEqual(dashboard.current().instances, []);
  assert.deepEqual(dashboard.current().confidence, { infrastructure: null, workloads: [] });
  assert.deepEqual(dashboard.current().recovery, {});
});

test('an obsolete response cannot apply after switching away and back to the same server', () => {
  const dashboard = createDashboardState();
  dashboard.selectServer('alpha');
  const obsoleteAlphaRequest = dashboard.beginRequest();

  dashboard.selectServer('bravo');
  dashboard.selectServer('alpha');
  const currentAlphaRequest = dashboard.beginRequest();

  assert.equal(dashboard.applySnapshot(obsoleteAlphaRequest, snapshot('obsolete-vm', '2026-08-17T12:00:00.000Z')), false);
  assert.deepEqual(dashboard.current().instances, []);

  assert.equal(dashboard.applySnapshot(currentAlphaRequest, snapshot('current-vm', '2026-08-17T12:01:00.000Z')), true);
  assert.deepEqual(dashboard.current().instances, [{ name: 'current-vm', status: 'Running' }]);
  assert.equal(dashboard.current().generatedAt, '2026-08-17T12:01:00.000Z');
});

test('only the newest request for one server may update dashboard state', () => {
  const dashboard = createDashboardState();
  dashboard.selectServer('alpha');
  const olderRequest = dashboard.beginRequest();
  const newerRequest = dashboard.beginRequest();

  assert.equal(dashboard.applySnapshot(newerRequest, snapshot('new-vm', '2026-08-17T12:02:00.000Z')), true);
  assert.equal(dashboard.applySnapshot(olderRequest, snapshot('old-vm', '2026-08-17T12:01:00.000Z')), false);
  assert.deepEqual(dashboard.current().instances, [{ name: 'new-vm', status: 'Running' }]);
});
