import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cephMigrationBlock } from '../public/cephMigrationBlock.js';

test('a null health (the fetch itself failed) blocks', () => {
  const result = cephMigrationBlock(null);
  assert.equal(result.blocked, true);
  assert.match(result.reason, /couldn't verify/i);
});

test('configured:false never blocks, regardless of any other field', () => {
  assert.deepEqual(cephMigrationBlock({ configured: false }), { blocked: false, reason: '' });
});

test('reachable:false blocks and surfaces the error', () => {
  const result = cephMigrationBlock({ configured: true, reachable: false, error: 'connect ECONNREFUSED' });
  assert.equal(result.blocked, true);
  assert.match(result.reason, /connect ECONNREFUSED/);
});

test('a non-HEALTH_OK overallStatus blocks even with all OSDs up', () => {
  const result = cephMigrationBlock({
    configured: true, reachable: true, overallStatus: 'HEALTH_WARN',
    osds: { up: 3, in: 3, total: 3 },
  });
  assert.equal(result.blocked, true);
  assert.match(result.reason, /HEALTH_WARN/);
});

test('any OSD down or not-in blocks even when overallStatus is HEALTH_OK', () => {
  const result = cephMigrationBlock({
    configured: true, reachable: true, overallStatus: 'HEALTH_OK',
    osds: { up: 2, in: 3, total: 3 },
  });
  assert.equal(result.blocked, true);
  assert.match(result.reason, /1 of 3/);
});

test('fully healthy (HEALTH_OK, all OSDs up and in) does not block', () => {
  const result = cephMigrationBlock({
    configured: true, reachable: true, overallStatus: 'HEALTH_OK',
    osds: { up: 3, in: 3, total: 3 },
  });
  assert.deepEqual(result, { blocked: false, reason: '' });
});
