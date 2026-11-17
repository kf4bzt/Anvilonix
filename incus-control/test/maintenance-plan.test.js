import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { buildMaintenancePlan, collectMaintenanceRecovery } from '../lib/maintenancePlan.js';
import { makeApp, loggedInAgent } from './_agent.js';

const now = Date.parse('2026-11-12T12:00:00Z');
const source = { status: 'available', label: 'Source' };
const workload = (name, location = 'one') => ({ name, location, type: 'virtual-machine', status: 'Running', storage: [{ device: 'root', pool: 'shared' }], nics: [{ name: 'eth0', network: 'br0' }], addresses: ['10.0.0.2'] });
const snapshot = extra => ({ schemaVersion: 1, generatedAt: new Date(now).toISOString(), server: { id: 'lab', name: 'Lab' }, clusterEnabled: true,
  sources: Object.fromEntries(['server', 'instances', 'cluster', 'members', 'pools', 'networks', 'forwards', 'services', 'loadbalancers'].map(key => [key, source])),
  members: [{ name: 'one', status: 'Online' }, { name: 'two', status: 'Online' }], instances: [workload('web'), workload('other', 'two')],
  pools: [{ name: 'shared', driver: 'ceph', status: 'Created' }], networks: [{ name: 'br0', type: 'bridge' }], loadbalancers: [], forwards: [],
  services: [{ id: 'url', label: 'Public site', dependsOn: ['inst:web'] }], ...extra });
const plan = (extra = {}, options = {}) => buildMaintenancePlan({ snapshot: snapshot(extra), nodeId: 'host:one', now, ...options });

test('host preview follows dependencies without including other-member workloads or shared pools', () => {
  const result = plan();
  assert.equal(result.readOnly, true); assert.deepEqual(result.workloads.map(w => w.name), ['web']);
  assert.deepEqual(result.dependents.map(w => w.name).sort(), ['Public site', 'web']);
  assert.equal(result.dependents.find(w => w.name === 'Public site').path.length, 2);
  assert.equal(result.checks.find(c => c.id === 'members').status, 'info');
  assert.match(result.checks.find(c => c.id === 'members').detail, /does not establish migration/);
  assert.match(result.summary, /not authorization/); assert.equal(result.checklist.length, 3);
});
test('stopped workload baseline does not suggest starting every workload', () => {
  const result = plan({ instances: [{ ...workload('web'), status: 'Stopped' }] }, { nodeId: 'inst:web' });
  assert.equal(result.workloads[0].baselineStatus, 'Stopped');
  assert.equal(result.checks.find(c => c.id === 'target-state').status, 'warning');
  assert.match(result.checks.find(c => c.id === 'target-state').detail, /do not assume/);
});
test('standalone, last-member, unknown placement and partial sources identify limitations', () => {
  const standalone = plan({ clusterEnabled: false, members: [] }, { nodeId: 'host:standalone' });
  assert.equal(standalone.workloads.length, 2); assert.equal(standalone.checks.find(c => c.id === 'members').status, 'warning');
  assert.equal(plan({ members: [{ name: 'one', status: 'Online' }, { name: 'two', status: 'Offline' }] }).checks.find(c => c.id === 'members').status, 'warning');
  const partial = plan({ instances: [workload('web'), workload('unplaced', null)], sources: { server: source, instances: { status: 'unavailable', label: 'Instances' } } });
  assert.equal(partial.loadedInventoryComplete, false); assert.equal(partial.checks.find(c => c.id === 'incus-read').status, 'unknown');
  assert.ok(partial.uncertainties.some(u => u.includes('unknown host placement'))); assert.equal(partial.workloads.length, 1);
});
test('IP-inferred effects require explicit opt-in and preserve inferred evidence', () => {
  const extra = { instances: [workload('web')], forwards: [{ network: 'br0', listenAddress: '203.0.113.1', targetAddress: '10.0.0.2', listenPort: '443' }] };
  assert.ok(!plan(extra).dependents.some(item => item.type === 'forward'));
  assert.equal(plan(extra, { includeInferred: true }).dependents.find(item => item.type === 'forward').evidence, 'inferred');
});
test('backup age, failed runs, future clocks and missing records never imply verified restore', () => {
  for (const [row, expected] of [
    [{ latestBackupAt: '2026-11-12T10:00:00Z' }, 'reported'], [{ latestBackupAt: '2026-11-10T10:00:00Z' }, 'aging'],
    [{ latestBackupAt: '2026-11-12T10:00:00Z', lastRunStatus: 'failed' }, 'warning'],
    [{ latestBackupAt: '2026-11-12T10:00:00Z', remoteStatus: 'failed' }, 'warning'],
    [{ latestBackupAt: '2026-11-14T10:00:00Z' }, 'unknown'], [{ latestBackupAt: null }, 'missing'], [{ ambiguous: true }, 'unknown'],
  ]) {
    const result = plan({}, { recovery: { status: 'available', workloads: [{ name: 'web', ...row }] } });
    assert.equal(result.recovery.workloads[0].state, expected);
    assert.notEqual(result.checks.find(check => check.id === 'recovery').status, 'passed');
    assert.ok(result.uncertainties.some(text => text.includes('does not prove restore success')));
  }
  assert.equal(plan().recovery.workloads[0].state, 'unknown');
});
test('removed, unsupported and referenced-only resources are handled explicitly', () => {
  assert.throws(() => plan({}, { nodeId: 'inst:removed' }), { statusCode: 404 });
  assert.equal(plan({}, { nodeId: 'pool:shared' }).target.type, 'pool');
  assert.equal(plan({}, { nodeId: 'net:br0' }).target.type, 'network');
  assert.throws(() => plan({ instances: [], sources: { instances: { status: 'unavailable' } } }, { nodeId: 'inst:web' }), { statusCode: 503 });
  assert.throws(() => plan({ instances: [], members: [], clusterEnabled: null }, { nodeId: 'host:standalone' }), { statusCode: 503 });
  const result = plan({ members: [] }); assert.equal(result.target.known, false); assert.equal(result.loadedInventoryComplete, false);
  assert.ok(result.uncertainties.some(text => text.includes('placement reference')));
});
const server = { id: 'lab', name: 'Lab', apiUrl: 'https://lab.test:8443', fingerprint: 'AA' };
const backupStatus = () => ({ sources: [{ id: 'matched', type: 'incus', apiUrl: server.apiUrl, fingerprint: 'AA', token: 'PRIVATE' }, { id: 'other', type: 'incus', apiUrl: 'https://other.test', fingerprint: 'BB' }],
  resources: [{ sourceId: 'matched', instance: 'web', latestBackup: { createdAt: '2026-11-12T10:00:00Z', name: '/PRIVATE/archive' }, lastRun: { status: 'success', remoteStatus: 'success', error: 'PRIVATE' } }, { sourceId: 'other', instance: 'web', latestBackup: { createdAt: '2026-11-12T11:00:00Z' } }], token: 'PRIVATE' });
test('recovery uses exact server identity and projects only selected workload metadata', async () => {
  const result = await collectMaintenanceRecovery({ server, names: ['web', 'missing'], readStatus: async () => backupStatus() });
  assert.equal(result.status, 'available'); assert.equal(result.workloads.length, 2);
  assert.equal(result.workloads[0].latestBackupAt, '2026-11-12T10:00:00.000Z'); assert.equal(result.workloads[1].latestBackupAt, null);
  assert.ok(!JSON.stringify(result).includes('PRIVATE')); assert.ok(!JSON.stringify(result).includes('https://'));
  const unmatched = await collectMaintenanceRecovery({ server: { ...server, fingerprint: 'different' }, names: ['web'], readStatus: async () => backupStatus() });
  assert.equal(unmatched.status, 'unmatched'); assert.deepEqual(unmatched.workloads, []);
});
test('recovery failure, deadline and duplicate records preserve uncertainty', async () => {
  for (const readStatus of [async () => null, async () => { throw new Error('PRIVATE'); }, () => new Promise(() => {})]) {
    const result = await collectMaintenanceRecovery({ server, names: ['web'], readStatus, timeoutMs: 5 });
    assert.equal(result.status, 'unavailable'); assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  }
  const status = backupStatus(); status.resources.push(status.resources[0]);
  const ambiguous = await collectMaintenanceRecovery({ server, names: ['web'], readStatus: async () => status });
  assert.equal(ambiguous.workloads[0].ambiguous, true);
});
test('signed-in API collects fresh data, stays read-only and validates scope and input', async () => {
  let inventoryCalls = 0, mutationCalls = 0;
  const client = {
    listInstances: async () => { inventoryCalls++; return [{ name: 'web', type: 'virtual-machine', status: 'Running', location: 'one' }]; },
    listNetworks: async () => [], listStoragePools: async () => [], getCluster: async () => ({ enabled: true }),
    listClusterMembers: async () => [{ server_name: 'one', status: 'Online' }], serverInfo: async () => ({ environment: { server_name: 'Lab' } }),
    stopInstance: async () => { mutationCalls++; }, evacuateMember: async () => { mutationCalls++; },
  };
  const { app } = await makeApp({ users: [{ username: 'viewer', role: 'viewer' }], clientFactory: async () => client, fetchAnvilonixStatus: async () => backupStatus(), triggerAnvilonixBackup: async () => { mutationCalls++; } });
  app.locals.loadBalancerStore = { list: () => [] };
  const admin = await loggedInAgent(app), viewer = await loggedInAgent(app, 'pw', 'viewer');
  const created = await admin.post('/api/servers').send(server); assert.equal(created.status, 201);
  const path = `/api/servers/${created.body.id}/topology/maintenance-plan`;
  assert.equal((await request(app).get(path).query({ nodeId: 'host:one' })).status, 401);
  for (let i = 0; i < 2; i++) {
    const response = await viewer.get(path).query({ nodeId: 'inst:web' });
    assert.equal(response.status, 200); assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.body.readOnly, true); assert.equal(response.body.target.name, 'web'); assert.ok(!JSON.stringify(response.body).includes('PRIVATE'));
  }
  assert.equal(inventoryCalls, 2); assert.equal(mutationCalls, 0);
  assert.equal((await viewer.get(path).query({ nodeId: 'inst:removed' })).status, 404);
  assert.equal((await viewer.get(path).query({ nodeId: 'pool:shared' })).status, 400);
  assert.equal((await viewer.get(path).query({ nodeId: 'host:one', includeInferred: 'maybe' })).status, 400);
  assert.equal((await viewer.get('/api/servers/unknown/topology/maintenance-plan').query({ nodeId: 'host:one' })).status, 404);
});
