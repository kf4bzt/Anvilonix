import test from 'node:test';
import assert from 'node:assert/strict';
import { instanceOperationActive, waitForInstanceOperationsToEnd } from '../lib/incusOperations.js';

const ops = (...running) => ({ getOperations: async () => ({ running, success: [] }) });

test('an unfinished backup or instance operation counts as active; finished or unrelated ones do not', async () => {
  assert.equal(await instanceOperationActive(ops(), 'linkwarden'), false);
  assert.equal(await instanceOperationActive(ops({ status: 'Running', description: 'Backing up instance', resources: {} }), 'other'), true);
  assert.equal(await instanceOperationActive(ops({ status: 'Running', description: 'Exec', resources: { instances: ['/1.0/instances/linkwarden'] } }), 'linkwarden'), true);
  assert.equal(await instanceOperationActive(ops({ status: 'Running', description: 'Exec', resources: { instances: ['/1.0/instances/web'] } }), 'linkwarden'), false);
  assert.equal(await instanceOperationActive({ getOperations: async () => ({ running: [{ status: 'Success', description: 'Backing up' }] }) }, 'linkwarden'), false);
  assert.equal(await instanceOperationActive(ops(null), 'linkwarden'), true); // unparseable fails closed
  await assert.rejects(instanceOperationActive({ getOperations: async () => [] }, 'x'), /Cannot verify/);
});

test('waiting returns once Incus reports nothing active, and gives up at the deadline', async () => {
  let now = 0, calls = 0;
  const ending = { getOperations: async () => (++calls < 3 ? { running: [{ status: 'Running', description: 'Backing up instance' }] } : { running: [] }) };
  assert.equal(await waitForInstanceOperationsToEnd(ending, 'linkwarden', { timeoutMs: 60000, intervalMs: 5000, sleep: async (ms) => { now += ms; }, clock: () => now }), true);
  assert.equal(calls, 3);
  now = 0;
  const stuck = { getOperations: async () => ({ running: [{ status: 'Running', description: 'Backing up instance' }] }) };
  assert.equal(await waitForInstanceOperationsToEnd(stuck, 'linkwarden', { timeoutMs: 20000, intervalMs: 5000, sleep: async (ms) => { now += ms; }, clock: () => now }), false);
  now = 0;
  const down = { getOperations: async () => { throw new Error('ECONNREFUSED'); } };
  assert.equal(await waitForInstanceOperationsToEnd(down, 'linkwarden', { timeoutMs: 10000, intervalMs: 5000, sleep: async (ms) => { now += ms; }, clock: () => now }), false);
});
