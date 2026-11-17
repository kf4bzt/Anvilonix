import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { buildFailureReadiness, buildFailureSimulation, failureOptions } from '../lib/failureSimulation.js';
import { buildTopologySnapshot, instanceCapacity } from '../lib/topologySnapshot.js';
import { makeApp, loggedInAgent } from './_agent.js';

const now = Date.parse('2026-11-17T12:00:00Z');
const GiB = 1024 ** 3;
const source = { status: 'available', label: 'Source' };
const capacity = (memoryLimit, extra = {}) => ({ memoryLimit, memoryUsed: GiB, cpuAllocated: 2, devices: [{ type: 'disk', nictype: '' }, { type: 'nic', nictype: 'bridged' }], ...extra });
const workload = (name, location, pool, cap = capacity('2GiB'), status = 'Running') => ({ name, location, type: 'container', status,
  storage: [{ device: 'root', pool, root: true }], nics: [], addresses: [], capacity: cap });
const voters = ['database'];
const snapshot = (extra = {}) => ({ schemaVersion: 1, generatedAt: new Date(now).toISOString(), server: { id: 'lab', name: 'Lab' }, clusterEnabled: true,
  sources: Object.fromEntries(['server', 'instances', 'cluster', 'members', 'pools', 'networks', 'forwards', 'services', 'loadbalancers', 'resources'].map(key => [key, source])),
  members: [{ name: 'one', status: 'Online', roles: voters }, { name: 'two', status: 'Online', roles: voters }, { name: 'three', status: 'Online', roles: voters }],
  hostResources: [{ name: 'one', cpuTotal: 8, memoryTotal: 16 * GiB, memoryUsed: 8 * GiB }, { name: 'two', cpuTotal: 8, memoryTotal: 16 * GiB, memoryUsed: 8 * GiB }, { name: 'three', cpuTotal: 4, memoryTotal: 8 * GiB, memoryUsed: 6 * GiB }],
  pools: [{ name: 'ceph', driver: 'ceph', status: 'Created' }, { name: 'local', driver: 'btrfs', status: 'Created' }],
  instances: [workload('web', 'one', 'ceph'), workload('db', 'one', 'local'), workload('other', 'two', 'ceph')],
  networks: [], loadbalancers: [], forwards: [],
  services: [{ id: 'site', label: 'Public site', dependsOn: ['inst:web'] }, { id: 'app', label: 'App', dependsOn: ['inst:web', 'inst:db'] }, { id: 'unrelated', label: 'Unrelated', dependsOn: ['inst:other'] }],
  ...extra });
const simulate = (extra = {}, options = {}) => buildFailureSimulation({ snapshot: snapshot(extra), member: 'one', now, ...options });
const row = (result, name) => result.workloads.find(item => item.name === name);

test('local storage needs restore while shared storage relocates to the member with most free memory', () => {
  const result = simulate();
  assert.equal(result.readOnly, true);
  assert.equal(row(result, 'db').outcome, 'needs-restore');
  assert.match(row(result, 'db').reason, /local to the failed host/);
  assert.equal(row(result, 'web').outcome, 'relocatable');
  assert.equal(row(result, 'web').placement, 'two');
  assert.equal(result.workloads.some(item => item.name === 'other'), false);
  assert.deepEqual(result.survivors, ['two', 'three']);
  assert.equal(result.quorum.status, 'kept');
  assert.equal(result.complete, true);
});

test('services take the worst outcome of the displaced workloads they depend on', () => {
  const result = simulate();
  assert.deepEqual(result.services.map(item => [item.label, item.outcome, item.via]), [['App', 'needs-restore', ['db', 'web']], ['Public site', 'relocatable', ['web']]]);
  assert.deepEqual(result.summary.services, { affected: 2, down: 1, recoverable: 1, unknown: 0 });
});

test('first-fit-decreasing placement respects the reserve and reports no capacity deterministically', () => {
  const instances = [workload('big', 'one', 'ceph', capacity('7GiB')), workload('mid', 'one', 'ceph', capacity('2GiB')), workload('small', 'one', 'ceph', capacity('1GiB'))];
  const result = simulate({ instances }, { reservePercent: 10 });
  // two: 16 - 8 - 1.6 = 6.4 GiB free; three: 8 - 6 - 0.8 = 1.2 GiB free.
  assert.equal(row(result, 'big').outcome, 'no-capacity');
  assert.equal(row(result, 'mid').placement, 'two');
  assert.equal(row(result, 'small').placement, 'two');
  const two = result.survivorLoad.find(host => host.name === 'two');
  assert.deepEqual(two.placed, ['mid', 'small']);
  assert.equal(Math.round(two.memoryFreeAfter / GiB * 10) / 10, 3.4);
  assert.deepEqual(simulate({ instances }, { reservePercent: 10 }).workloads, result.workloads);
  const roomy = simulate({ instances }, { reservePercent: 0 });
  assert.equal(row(roomy, 'big').outcome, 'relocatable');
});

test('unbounded workloads use current memory plus headroom, and unknown demand is not placed', () => {
  const result = simulate({ instances: [workload('free', 'one', 'ceph', capacity(null, { memoryUsed: 2 * GiB })), workload('blind', 'one', 'ceph', capacity(null, { memoryUsed: null }))] });
  assert.equal(row(result, 'free').unbounded, true);
  assert.equal(row(result, 'free').demandBytes, Math.ceil(2.5 * GiB));
  assert.equal(row(result, 'blind').outcome, 'unknown');
  assert.ok(result.uncertainties.some(text => text.includes('125%')));
});

test('percentage memory limits resolve against the failed host', () => {
  const result = simulate({ instances: [workload('half', 'one', 'ceph', capacity('25%'))] });
  assert.equal(row(result, 'half').demandBytes, 4 * GiB);
});

test('pinned devices block relocation, and missing device inventory is unknown', () => {
  const gpu = capacity('1GiB', { devices: [{ type: 'gpu', nictype: '' }] });
  const sriov = capacity('1GiB', { devices: [{ type: 'nic', nictype: 'sriov' }] });
  const result = simulate({ instances: [workload('gpu', 'one', 'ceph', gpu), workload('fast-nic', 'one', 'ceph', sriov), workload('unknown', 'one', 'ceph', capacity('1GiB', { devices: null }))] });
  assert.equal(row(result, 'gpu').outcome, 'pinned');
  assert.equal(row(result, 'fast-nic').outcome, 'pinned');
  assert.equal(row(result, 'unknown').outcome, 'unknown');
  // Local storage is decided before devices: the data is gone either way.
  assert.equal(row(simulate({ instances: [workload('both', 'one', 'local', gpu)] }), 'both').outcome, 'needs-restore');
});

test('stopped workloads are classified but not placed', () => {
  const result = simulate({ instances: [workload('idle', 'one', 'ceph', capacity('64GiB'), 'Stopped')] });
  assert.equal(row(result, 'idle').outcome, 'relocatable');
  assert.equal(row(result, 'idle').placement, null);
  assert.deepEqual([result.summary.displaced, result.summary.stopped], [0, 1]);
});

test('quorum is kept, lost or unknown from database roles', () => {
  const lost = simulate({ members: [{ name: 'one', status: 'Online', roles: voters }, { name: 'two', status: 'Offline', roles: voters }, { name: 'three', status: 'Online', roles: [] }] });
  assert.deepEqual(lost.quorum, { status: 'lost', databaseMembers: 2, surviving: 0 });
  assert.match(lost.uncertainties[0], /quorum would be lost/);
  const nonVoter = simulate({ members: [{ name: 'one', status: 'Online', roles: [] }, { name: 'two', status: 'Online', roles: voters }] });
  assert.equal(nonVoter.quorum.status, 'kept');
  assert.equal(simulate({ members: [{ name: 'one', status: 'Online' }, { name: 'two', status: 'Online' }] }).quorum.status, 'unknown');
});

test('a standalone server needs restore for every workload', () => {
  const result = buildFailureSimulation({ snapshot: snapshot({ clusterEnabled: false, standaloneName: 'solo', members: [] }), member: 'solo', now });
  assert.equal(result.standalone, true);
  assert.ok(result.workloads.every(item => item.outcome === 'needs-restore'));
  assert.equal(result.workloads.length, 3);
  assert.equal(result.quorum.status, 'not-applicable');
  assert.throws(() => buildFailureSimulation({ snapshot: snapshot({ clusterEnabled: false, standaloneName: 'solo', members: [] }), member: 'other', now }), { statusCode: 404 });
});

test('incomplete sources, unknown placement and unknown members are reported, never treated as safe', () => {
  const partial = simulate({ sources: { ...snapshot().sources, resources: { status: 'partial', label: 'Host hardware resources' } },
    hostResources: [{ name: 'one', cpuTotal: 8, memoryTotal: 16 * GiB, memoryUsed: 8 * GiB }], instances: [workload('web', 'one', 'ceph'), workload('floating', null, 'ceph')] });
  assert.equal(partial.complete, false);
  assert.deepEqual(partial.unknownPlacement, ['floating']);
  assert.equal(row(partial, 'web').outcome, 'unknown');
  assert.match(row(partial, 'web').reason, /could not be read/);
  assert.ok(partial.uncertainties.some(text => text.includes('Memory readings are missing')));
  assert.throws(() => simulate({}, { member: 'gone' }), { statusCode: 404 });
  assert.throws(() => simulate({ members: [], sources: { ...snapshot().sources, members: { status: 'unavailable' } } }), { statusCode: 503 });
  assert.throws(() => simulate({ clusterEnabled: null }), { statusCode: 503 });
});

test('recovery metadata is attached only to workloads that need a restore', () => {
  const recovery = { status: 'available', checkedAt: '2026-11-17T11:59:00Z', workloads: [{ name: 'db', latestBackupAt: '2026-11-17T01:00:00.000Z', lastRunStatus: 'success', remoteStatus: 'success' }] };
  const result = simulate({}, { recovery });
  assert.equal(row(result, 'db').recovery.latestBackupAt, '2026-11-17T01:00:00.000Z');
  assert.equal(row(result, 'web').recovery, undefined);
  assert.equal(result.recovery.status, 'available');
});

test('N-1 readiness simulates each online member and names the worst one', () => {
  const result = buildFailureReadiness({ snapshot: snapshot(), now });
  assert.deepEqual(result.members.map(item => item.member), ['one', 'two', 'three']);
  assert.equal(result.worst, 'one');
  assert.equal(result.members.find(item => item.member === 'one').summary.services.down, 1);
});

test('options are validated', () => {
  assert.deepEqual(failureOptions({ member: 'one' }), { member: 'one', reservePercent: 10, includeInferred: false });
  assert.throws(() => failureOptions({}), { statusCode: 400 });
  assert.throws(() => failureOptions({ member: 'one', reservePercent: '60' }), { statusCode: 400 });
  assert.throws(() => failureOptions({ member: 'one', reservePercent: '-1' }), { statusCode: 400 });
  assert.throws(() => failureOptions({ member: 'one', includeInferred: 'maybe' }), { statusCode: 400 });
});

test('instance capacity exposes only limits, usage and device kinds', () => {
  const result = instanceCapacity({ status: 'Running', expanded_config: { 'limits.memory': '2GiB', 'limits.cpu': '0-3', 'environment.SECRET': 'PRIVATE' },
    expanded_devices: { root: { type: 'disk', path: '/', pool: 'ceph', source: '/PRIVATE' }, eth0: { type: 'nic', nictype: 'bridged', parent: 'br0', hwaddr: 'PRIVATE' } },
    state: { memory: { usage: 123 } } });
  assert.deepEqual(result, { memoryLimit: '2GiB', memoryUsed: 123, cpuAllocated: 4, devices: [{ type: 'disk', nictype: '' }, { type: 'nic', nictype: 'bridged' }] });
  assert.equal(instanceCapacity({ status: 'Stopped', config: {}, devices: {} }).memoryUsed, null);
});

const rawClient = (calls) => ({
  listInstances: async () => [{ name: 'web', type: 'container', status: 'Running', location: 'one', expanded_config: { 'limits.memory': '1GiB' },
    expanded_devices: { root: { type: 'disk', path: '/', pool: 'ceph' } }, state: { memory: { usage: GiB / 2 } } }],
  listNetworks: async () => [], listStoragePools: async () => [{ name: 'ceph', driver: 'ceph', status: 'Created' }],
  getCluster: async () => ({ enabled: true }), serverInfo: async () => ({ environment: { server_name: 'one' } }),
  listClusterMembers: async () => [{ server_name: 'one', status: 'Online', roles: ['database'] }, { server_name: 'two', status: 'Online', roles: ['database'] }, { server_name: 'three', status: 'Online', roles: ['database'] }],
  getResources: async (target) => { calls.push(target); if (target === 'three') throw new Error('down'); return { cpu: { total: 8 }, memory: { total: 16 * GiB, used: 4 * GiB } }; },
  stopInstance: async () => { calls.push('MUTATION'); },
});

test('the capacity snapshot is opt-in and marks unreadable host resources as partial', async () => {
  const calls = [];
  const declarations = { list: async () => [] };
  const plain = await buildTopologySnapshot({ server: { id: 'lab', name: 'Lab' }, clientFactory: async () => rawClient(calls), declarations });
  assert.equal(plain.hostResources, undefined);
  assert.equal(plain.instances[0].capacity, undefined);
  assert.equal(plain.members[0].roles, undefined);
  assert.deepEqual(calls, []);
  const full = await buildTopologySnapshot({ server: { id: 'lab', name: 'Lab' }, clientFactory: async () => rawClient(calls), declarations, includeCapacity: true });
  assert.deepEqual(calls.sort(), ['one', 'three', 'two']);
  assert.equal(full.sources.resources.status, 'partial');
  assert.deepEqual(full.members[0].roles, ['database']);
  assert.equal(full.instances[0].capacity.memoryLimit, '1GiB');
  assert.deepEqual(full.hostResources.find(host => host.name === 'three'), { name: 'three', cpuTotal: null, memoryTotal: null, memoryUsed: null });
});

test('signed-in API runs the simulation and readiness read-only with validated input', async () => {
  const calls = [];
  const { app } = await makeApp({ users: [{ username: 'viewer', role: 'viewer' }], clientFactory: async () => rawClient(calls), fetchAnvilonixStatus: async () => ({ sources: [], resources: [] }) });
  app.locals.loadBalancerStore = { list: () => [] };
  const admin = await loggedInAgent(app), viewer = await loggedInAgent(app, 'pw', 'viewer');
  const created = await admin.post('/api/servers').send({ id: 'lab', name: 'Lab', apiUrl: 'https://lab.test:8443', fingerprint: 'AA' });
  assert.equal(created.status, 201);
  const base = `/api/servers/${created.body.id}/topology`;
  assert.equal((await request(app).get(base + '/failure-simulation').query({ member: 'one' })).status, 401);
  const result = await viewer.get(base + '/failure-simulation').query({ member: 'one' });
  assert.equal(result.status, 200);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.equal(result.body.workloads[0].placement, 'two');
  assert.equal((await viewer.get(base + '/failure-simulation').query({ member: 'one', reservePercent: '99' })).status, 400);
  assert.equal((await viewer.get(base + '/failure-simulation').query({ member: 'missing' })).status, 404);
  const readiness = await viewer.get(base + '/failure-readiness');
  assert.equal(readiness.status, 200);
  assert.deepEqual(readiness.body.members.map(item => item.member), ['one', 'two', 'three']);
  assert.equal((await viewer.get('/api/servers/unknown/topology/failure-readiness')).status, 404);
  assert.equal(calls.includes('MUTATION'), false);
});
