import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTopologyGraph } from '../public/topologyGraph.js';
import { alertContextFreshness, mapTopologyAlerts, topologyNodeAlertContext } from '../public/topologyAlertContext.js';
import { collectTopologyAlerts } from '../lib/topologyAlerts.js';
import { createAlertStore } from '../lib/alertStore.js';
import { createAlertEvaluator } from '../lib/alertEvaluator.js';
import { makeApp, loggedInAgent } from './_agent.js';

const now = Date.parse('2026-11-12T12:00:00Z');
const alert = (rule, subject, extra = {}) => ({ key: `${rule}:${subject}`, serverId: 'lab', rule, subject, severity: 'warning', title: 'Signal', message: 'Synthetic observation', state: 'active', firstSeen: new Date(now).toISOString(), lastSeen: new Date(now).toISOString(), ...extra });
const context = items => ({ schemaVersion: 1, status: 'available', evaluatedAt: new Date(now).toISOString(), completedAt: new Date(now).toISOString(), items });
const graph = () => buildTopologyGraph({ clusterEnabled: true, members: [{ name: 'one', status: 'Online' }, { name: 'two', status: 'Online' }], pools: [{ name: 'shared', driver: 'ceph' }], networks: [{ name: 'br0' }], instances: [
  { name: 'web', type: 'virtual-machine', location: 'one', status: 'Running', storage: [{ device: 'root', pool: 'shared' }], nics: [{ network: 'br0' }], addresses: ['10.0.0.2'] },
  { name: 'other', type: 'virtual-machine', location: 'two', status: 'Running', storage: [{ device: 'root', pool: 'shared' }] },
], services: [{ id: 'site', label: 'Public site', dependsOn: ['inst:web'] }], forwards: [{ network: 'br0', listenAddress: '203.0.113.1', targetAddress: '10.0.0.2', listenPort: '443' }] });

test('member-scoped pool pressure maps to that member without implying all shared-pool consumers are affected', () => {
  const g = graph(), model = mapTopologyAlerts(g, context([alert('member-storage-pressure', 'one/shared')]));
  assert.equal(model.byNode.get('host:one').length, 1); assert.equal(model.byNode.has('pool:shared'), false);
  assert.equal(topologyNodeAlertContext(g, model, 'inst:web').upstream.length, 1);
  assert.equal(topologyNodeAlertContext(g, model, 'inst:other').upstream.length, 0);
});
test('rule and exact subject determine mapping; global advisories and unknown subjects are not guessed', () => {
  const g = graph(), model = mapTopologyAlerts(g, context([alert('server-unreachable', ''), alert('incus-outdated', ''), alert('gitops-stale-drift', 'uuid', { title: 'web is named here' }), alert('instance-down', 'web-prefix', { message: 'web' })]));
  assert.equal(model.environment.length, 2); assert.equal(model.unmatched.length, 2); assert.equal(model.mapped.length, 0);
  const malformedMember = mapTopologyAlerts(g, context([alert('member-storage-pressure', 'one/shared/unexpected')]));
  assert.equal(malformedMember.unmatched.length, 1);
});
test('direct and upstream signals retain path evidence, with IP-inferred paths excluded by default', () => {
  const g = graph(), model = mapTopologyAlerts(g, context([alert('instance-down', 'web'), alert('member-down', 'one')]));
  const web = topologyNodeAlertContext(g, model, 'inst:web'); assert.equal(web.direct.length, 1); assert.equal(web.upstream.length, 1);
  const service = topologyNodeAlertContext(g, model, 'service:site'); assert.equal(service.upstream.length, 2); assert.ok(service.upstream.every(item => item.evidence === 'declared'));
  const fwd = g.nodes.find(node => node.type === 'forward');
  assert.equal(topologyNodeAlertContext(g, model, fwd.id).upstream.length, 0);
  assert.equal(topologyNodeAlertContext(g, model, fwd.id, { includeInferred: true }).upstream.length, 2);
});
test('stale, unknown, partial and unavailable alert sources cannot be called recent', () => {
  assert.equal(alertContextFreshness(context([]), now), 'recent');
  assert.equal(alertContextFreshness(context([]), now + 181000), 'stale');
  assert.equal(alertContextFreshness({ ...context([]), evaluatedAt: null }, now), 'unknown');
  assert.equal(alertContextFreshness({ ...context([]), completedAt: null }, now), 'unknown');
  assert.equal(alertContextFreshness({ ...context([]), status: 'partial' }, now), 'partial');
  assert.equal(alertContextFreshness({ ...context([]), status: 'unavailable' }, now), 'unavailable');
  assert.equal(alertContextFreshness(context([]), now - 120000), 'unknown');
});
test('an alert older than a same-named replacement workload stays unmatched', () => {
  const g = graph(); g.nodes.find(node => node.id === 'inst:web').data.createdAt = new Date(now + 1000).toISOString();
  const model = mapTopologyAlerts(g, context([alert('instance-down', 'web')]));
  assert.equal(model.mapped.length, 0); assert.match(model.unmatched[0].note, /identity may have changed/);
});
test('projection scopes server data, drops invalid entries and secrets, and bounds failures', async () => {
  const store = { topologySnapshot: async () => ({ active: [alert('instance-down', 'web', { token: 'PRIVATE' }), alert('member-down', 'other', { serverId: 'other' }), alert('broken', 'web', { severity: 'invalid' })], evaluation: { startedAt: new Date(now).toISOString(), completedAt: new Date(now).toISOString(), secret: 'PRIVATE' }, config: { webhook: 'PRIVATE' } }) };
  const result = await collectTopologyAlerts(store, 'lab'); assert.equal(result.status, 'partial'); assert.equal(result.items.length, 1); assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  for (const topologySnapshot of [async () => { throw new Error('PRIVATE'); }, () => new Promise(() => {})]) {
    const result = await collectTopologyAlerts({ topologySnapshot }, 'lab', { timeoutMs: 5 }); assert.equal(result.status, 'unavailable'); assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  }
});
test('evaluation provenance is persisted only for a completed cycle and matching registered environments', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'topo-alerts-')), store = createAlertStore(join(dir, 'alerts.json'));
  let failed = false;
  const evaluator = createAlertEvaluator({ listServers: async () => [{ id: 'lab' }], gather: async () => { if (failed) throw new Error('synthetic'); return { serverId: 'lab', reachable: true, instances: [] }; }, alertStore: store, clock: () => now });
  await evaluator.tick(); const first = await store.topologySnapshot('lab'); assert.equal(first.evaluation.startedAt, new Date(now).toISOString());
  assert.equal((await store.topologySnapshot('not-evaluated')).evaluation, null);
  failed = true; await assert.rejects(evaluator.tick()); assert.deepEqual((await store.topologySnapshot('lab')).evaluation, first.evaluation);
  assert.deepEqual(Object.keys(await store.snapshot()).sort(), ['active', 'history']);
});
test('signed-in alert-context API stays read-only, scoped and available when topology lookup fails', async () => {
  let mutations = 0;
  const { app } = await makeApp({ users: [{ username: 'viewer', role: 'viewer' }], postWebhook: async () => { mutations++; } });
  const admin = await loggedInAgent(app), viewer = await loggedInAgent(app, 'pw', 'viewer');
  const server = (await admin.post('/api/servers').send({ name: 'Lab', apiUrl: 'https://lab.test', fingerprint: 'AA' })).body;
  const item = alert('server-unreachable', '', { serverId: server.id });
  await app.locals.alertStore.persistEvaluation({ active: { [item.key]: item }, historyAppend: [], evaluatorState: {}, evaluation: { startedAt: new Date(now).toISOString(), completedAt: new Date(now).toISOString(), serverIds: [server.id] } });
  const result = await viewer.get(`/api/servers/${server.id}/topology/alert-context`);
  assert.equal(result.status, 200); assert.equal(result.headers['cache-control'], 'no-store'); assert.equal(result.body.items.length, 1); assert.equal(mutations, 0);
  assert.equal((await viewer.get('/api/servers/unknown/topology/alert-context')).status, 404);
  app.locals.alertStore = { topologySnapshot: async () => { throw new Error('PRIVATE'); } };
  const unavailable = await viewer.get(`/api/servers/${server.id}/topology/alert-context`); assert.equal(unavailable.body.status, 'unavailable'); assert.ok(!JSON.stringify(unavailable.body).includes('PRIVATE'));
});
