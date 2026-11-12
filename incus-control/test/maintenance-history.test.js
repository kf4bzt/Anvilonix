import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOperationalStore } from '../lib/operationalStore.js';
import { compareMaintenanceState, publicMaintenanceRun, maintenanceServerIdentity } from '../lib/maintenanceVerification.js';
import { createMaintenanceActions } from '../lib/maintenanceActions.js';
import { makeApp, loggedInAgent } from './_agent.js';

const baseline = { target: { name: 'web', type: 'instance' }, action: 'restart', workloads: [{ name: 'web', baselineStatus: 'Running', location: 'one' }] };
const snapshot = (instances, members = []) => ({ generatedAt: new Date().toISOString(), instances, members, sources: { instances: { status: 'available' }, members: { status: 'available' } } });

test('state comparisons distinguish expected state from reboot proof and service recovery', () => {
  const running = { name: 'web', status: 'Running', location: 'one' };
  let result = compareMaintenanceState(baseline, snapshot([running]), 'operator');
  assert.equal(result.summary, 'expected-state-observed'); assert.match(result.rows[0].detail, /does not prove a new boot/); assert.match(result.services, /were not tested/);
  result = compareMaintenanceState({ ...baseline, action: 'stop' }, snapshot([running]), 'operator');
  assert.equal(result.summary, 'review-required');
  result = compareMaintenanceState({ ...baseline, action: 'stop' }, snapshot([{ ...running, status: 'Stopped' }]), 'operator');
  assert.equal(result.rows[0].status, 'observed');
  assert.equal(compareMaintenanceState(baseline, snapshot([]), 'operator').rows[0].status, 'unknown');
  const partial = snapshot([running]); partial.sources.instances.status = 'unavailable';
  assert.equal(compareMaintenanceState(baseline, partial, 'operator').rows[0].status, 'unknown');
});

test('a same-named replacement or missing expected creation identity is not verified as the original workload', () => {
  const run = { ...baseline, workloads: [{ ...baseline.workloads[0], createdAt: '2026-11-01T00:00:00Z', instanceType: 'virtual-machine' }] };
  for (const current of [{ name: 'web', status: 'Running', createdAt: '2026-11-10T00:00:00Z', type: 'virtual-machine' }, { name: 'web', status: 'Running', type: 'virtual-machine' }]) {
    assert.equal(compareMaintenanceState(run, snapshot([current]), 'op').rows[0].status, 'unknown');
  }
  assert.match(compareMaintenanceState(baseline, snapshot([{ name: 'web', status: 'Running' }]), 'op').identityLimit, /cannot prove workload continuity/);
});

test('evacuation checks do not treat offline members, stopped guests or missing placement as healthy', () => {
  const run = { ...baseline, action: 'evacuate', target: { name: 'one', type: 'host' } };
  const moved = { name: 'web', status: 'Running', location: 'two' };
  assert.equal(compareMaintenanceState(run, snapshot([moved], [{ name: 'one', status: 'Evacuated' }]), 'op').summary, 'expected-state-observed');
  assert.equal(compareMaintenanceState(run, snapshot([moved], [{ name: 'one', status: 'Offline' }]), 'op').summary, 'review-required');
  for (const current of [{ ...moved, location: 'one' }, { ...moved, status: 'Stopped' }, { ...moved, location: null }]) assert.notEqual(compareMaintenanceState(run, snapshot([current], [{ name: 'one', status: 'Evacuated' }]), 'op').summary, 'expected-state-observed');
});

test('operational history preserves old data, serializes updates, scopes records and rejects stale notes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ic-maint-history-')), path = join(dir, 'operations.json');
  await writeFile(path, JSON.stringify({ schemaVersion: 1, audit: [{ id: 'old' }], recommendations: {} }));
  const store = createOperationalStore(path);
  const runs = await Promise.all(Array.from({ length: 6 }, () => store.startMaintenanceRun({ serverId: 'one', ...baseline })));
  assert.equal((await store.listMaintenanceRuns('one')).length, 6); assert.equal((await store.listAudit())[0].id, 'old');
  assert.equal(await store.getMaintenanceRun('two', runs[0].id), null);
  await store.updateMaintenanceRun('one', runs[0].id, { verification: { summary: 'review-required' } });
  let run = await store.updateMaintenanceRun('one', runs[0].id, { notes: { note: 'first', checks: {} } }, { expectedNotesAt: null });
  await assert.rejects(store.updateMaintenanceRun('one', runs[0].id, { notes: { note: 'stale' } }, { expectedNotesAt: null }), { statusCode: 409 });
  run = await store.updateMaintenanceRun('one', runs[0].id, { notes: { note: 'second', checks: {} } }, { expectedNotesAt: run.notes.updatedAt });
  assert.equal((await createOperationalStore(path).getMaintenanceRun('one', run.id)).notes.note, 'second');
  assert.equal(run.verification.summary, 'review-required');
});

function fixture(store) {
  const server = { id: 'lab', name: 'Lab', apiUrl: 'https://lab.test', fingerprint: 'AA' };
  const client = { serverInfo: async () => ({}), listInstances: async () => [{ name: 'web', status: 'Running', location: 'one', type: 'virtual-machine' }], listNetworks: async () => [], listStoragePools: async () => [], getCluster: async () => ({ enabled: true }), listClusterMembers: async () => [{ server_name: 'one', status: 'Online' }] };
  return { server, guard: createMaintenanceActions({ operationalStore: store, getServerStore: () => ({ get: async () => server }), clientFactory: () => client, getLoadBalancerStore: () => ({ list: () => [] }), declarations: { list: async () => [] } }) };
}
const reviewOptions = { username: 'admin', role: 'admin', serverId: 'lab', nodeId: 'inst:web', action: 'stop' };
test('execution records intent before submission and retains uncertain outcomes without retry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ic-maint-execute-')), store = createOperationalStore(join(dir, 'operations.json'));
  const { guard } = fixture(store); let calls = 0;
  let review = await guard.issue(reviewOptions);
  const result = await guard.execute({ ...reviewOptions, token: review.reviewToken }, async () => {
    calls++; assert.equal((await store.listMaintenanceRuns('lab'))[0].requestOutcome, 'submitting'); return {};
  });
  assert.equal((await store.getMaintenanceRun('lab', result.maintenanceRunId)).requestOutcome, 'returned');
  review = await guard.issue(reviewOptions); let failedId;
  await assert.rejects(guard.execute({ ...reviewOptions, token: review.reviewToken }, async () => { calls++; throw new Error('Synthetic request failure'); }), error => { failedId = error.maintenanceRunId; return true; });
  const failed = await store.getMaintenanceRun('lab', failedId); assert.equal(failed.requestOutcome, 'unknown'); assert.equal(calls, 2);
  assert.ok(!JSON.stringify(publicMaintenanceRun(failed)).includes('serverIdentity'));
  assert.ok(!JSON.stringify(publicMaintenanceRun(failed)).includes('Synthetic request failure'));
});

test('malformed operational data is preserved and prevents maintenance submission', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ic-maint-corrupt-')), path = join(dir, 'operations.json');
  for (const bad of [[], null, { schemaVersion: 1, maintenanceRuns: {} }]) {
    await writeFile(path, JSON.stringify(bad));
    const store = createOperationalStore(path), { guard } = fixture(store); let submitted = false;
    const review = await guard.issue(reviewOptions);
    await assert.rejects(guard.execute({ ...reviewOptions, token: review.reviewToken }, async () => { submitted = true; }), { statusCode: 503 });
    assert.equal(submitted, false);
    assert.equal(await readFile(path, 'utf8'), JSON.stringify(bad));
  }
});

test('recording failure prevents submission; finalization failure never claims the action did not run', async () => {
  let calls = 0;
  let { guard } = fixture({ startMaintenanceRun: async () => { throw new Error('disk'); } });
  let review = await guard.issue(reviewOptions);
  await assert.rejects(guard.execute({ ...reviewOptions, token: review.reviewToken }, async () => { calls++; }), { statusCode: 503 }); assert.equal(calls, 0);
  ({ guard } = fixture({ startMaintenanceRun: async () => ({ id: 'run' }), updateMaintenanceRun: async () => { throw new Error('disk'); } }));
  review = await guard.issue(reviewOptions);
  await assert.rejects(guard.execute({ ...reviewOptions, token: review.reviewToken }, async () => { calls++; return {}; }), error => error.actionPartial === true && error.maintenanceRunId === 'run');
  assert.equal(calls, 1);
});

test('history and verification APIs isolate servers, enforce roles, redact identity and detect endpoint changes', async () => {
  let status = 'Running', calls = 0;
  const client = { serverInfo: async () => ({}), listInstances: async () => [{ name: 'web', status, location: 'one', type: 'virtual-machine' }], listNetworks: async () => [], listStoragePools: async () => [], getCluster: async () => ({ enabled: true }), listClusterMembers: async () => [{ server_name: 'one', status: 'Online' }], instanceAction: async () => { calls++; status = 'Stopped'; return {}; } };
  const { app } = await makeApp({ clientFactory: () => client, users: [{ username: 'viewer', role: 'viewer' }], fetchAnvilonixStatus: async () => null }); app.locals.loadBalancerStore = { list: () => [] };
  const admin = await loggedInAgent(app), viewer = await loggedInAgent(app, 'pw', 'viewer');
  const server = (await admin.post('/api/servers').send({ name: 'Lab', apiUrl: 'https://lab.test', fingerprint: 'AA' })).body;
  const other = (await admin.post('/api/servers').send({ name: 'Other', apiUrl: 'https://other.test', fingerprint: 'BB' })).body;
  const base = `/api/servers/${server.id}/topology`;
  const review = await admin.get(`${base}/maintenance-action-review`).query({ nodeId: 'inst:web', action: 'stop' });
  const response = await admin.post(`/api/servers/${server.id}/instances/web/action`).send({ action: 'stop', maintenanceReviewToken: review.body.reviewToken }); assert.equal(response.status, 200);
  const path = `${base}/maintenance-runs/${response.body.maintenanceRunId}`;
  const list = await viewer.get(`${base}/maintenance-runs`); assert.equal(list.status, 200); assert.equal(list.headers['cache-control'], 'no-store'); assert.equal(list.body.length, 1);
  assert.ok(!JSON.stringify(list.body).includes('https://')); assert.ok(!JSON.stringify(list.body).includes('serverIdentity'));
  assert.equal((await viewer.post(`${path}/verify`)).status, 403);
  let checked = await admin.post(`${path}/verify`); assert.equal(checked.status, 200); assert.equal(checked.body.verification.summary, 'expected-state-observed'); assert.equal(calls, 1);
  const notes = { checks: { applications: true, console: false, owners: true }, note: 'Planned downtime checked.', expectedUpdatedAt: null };
  assert.equal((await viewer.put(`${path}/notes`).send(notes)).status, 403);
  assert.equal((await admin.put(`${path}/notes`).send(notes)).status, 200);
  assert.equal((await admin.put(`${path}/notes`).send(notes)).status, 409);
  assert.equal((await viewer.get(`/api/servers/${other.id}/topology/maintenance-runs/${response.body.maintenanceRunId}`)).status, 404);
  await admin.put(`/api/servers/${server.id}`).send({ fingerprint: 'changed' });
  assert.equal((await admin.post(`${path}/verify`)).status, 409); assert.equal(calls, 1);
  assert.notEqual(maintenanceServerIdentity(server), maintenanceServerIdentity({ ...server, fingerprint: 'changed' }));
});
