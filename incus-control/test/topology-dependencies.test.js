import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildTopologyGraph, topologyDependencies } from '../shared/topologyGraph.js';
import { buildTopologySnapshot } from '../lib/topologySnapshot.js';
import { createTopologyDeclarationStore, validateTopologyService } from '../lib/topologyDeclarations.js';
import { makeApp, loggedInAgent } from './_agent.js';

const instance = (name, location = 'member-a') => ({ name, location, type: 'virtual-machine', status: 'Running', nics: [{ name: 'eth0', network: 'br0' }], storage: [{ device: 'root', pool: 'shared', root: true }], addresses: ['10.20.0.2'] });
const snapshot = extra => ({ clusterEnabled: true, members: [{ name: 'member-a', status: 'Online' }, { name: 'member-b', status: 'Online' }], pools: [{ name: 'shared', driver: 'ceph', status: 'Created' }], networks: [{ name: 'br0', type: 'bridge', managed: true }], instances: [instance('web')], services: [], forwards: [], loadbalancers: [], ...extra });
const ids = items => items.map(item => item.id).sort();

test('host impact follows placement to consumers without claiming shared pool depends on a member', () => {
  const graph = buildTopologyGraph(snapshot({ instances: [instance('web'), instance('other', 'member-b')], services: [{ id: 'public', label: 'Public site', dependsOn: ['inst:web'] }] }));
  assert.deepEqual(ids(topologyDependencies(graph, 'host:member-a').dependents), ['inst:web', 'service:public']);
  assert.deepEqual(ids(topologyDependencies(graph, 'pool:shared').dependents), ['inst:other', 'inst:web', 'service:public']);
  assert.deepEqual(ids(topologyDependencies(graph, 'service:public').prerequisites), ['host:member-a', 'inst:web', 'net:br0', 'pool:shared']);
  assert.equal(topologyDependencies(graph, 'service:public').dependents.length, 0);
});

test('IP inference is opt-in, scoped to named network, and refuses ambiguity', () => {
  const forward = { network: 'br0', listenAddress: '203.0.113.1', listenPort: '443', targetAddress: '10.20.0.2', targetPort: '443' };
  const graph = buildTopologyGraph(snapshot({ forwards: [forward, { ...forward, listenPort: '8443' }] }));
  assert.equal(new Set(graph.nodes.filter(n => n.type === 'forward').map(n => n.id)).size, 2);
  assert.equal(topologyDependencies(graph, 'inst:web').dependents.length, 0);
  const inferred = topologyDependencies(graph, 'inst:web', { includeInferred: true }).dependents;
  assert.equal(inferred.filter(n => n.node.type === 'forward').length, 2);
  assert.ok(inferred.every(n => n.kind === 'inferred'));
  const ambiguous = buildTopologyGraph(snapshot({ instances: [instance('web'), instance('duplicate')], forwards: [forward] }));
  assert.equal(ambiguous.edges.filter(e => e.kind === 'inferred').length, 0); assert.equal(ambiguous.warnings.length, 1);
  const otherNetwork = instance('unrelated'); otherNetwork.nics[0].network = 'another';
  assert.equal(buildTopologyGraph(snapshot({ instances: [otherNetwork], forwards: [forward] })).edges.filter(e => e.kind === 'inferred').length, 0);
});

test('missing references stay explicit and parent interfaces remain host scoped', () => {
  const a = instance('a'), b = instance('b', 'member-b'), unknown = instance('unknown', null);
  for (const node of [a, b, unknown]) node.nics = [{ name: 'eth0', parent: 'eno1' }];
  a.storage[0].pool = 'missing';
  const graph = buildTopologyGraph(snapshot({ instances: [a, b, unknown], services: [{ id: 's', label: 'Unmapped', dependsOn: ['inst:removed'] }] }));
  assert.equal(graph.nodes.filter(n => n.id.startsWith('iface:')).length, 3);
  assert.equal(graph.nodes.find(n => n.id === 'pool:missing').known, false);
  assert.equal(graph.nodes.find(n => n.id === 'inst:removed').type, 'unresolved');
  assert.equal(graph.nodes.find(n => n.id === 'inst:unknown').placementUnknown, true);
  assert.ok(!ids(topologyDependencies(graph, 'host:member-a').dependents).includes('inst:unknown'));
  const standalone = buildTopologyGraph(snapshot({ clusterEnabled: false, members: [], instances: [a] }));
  assert.ok(ids(topologyDependencies(standalone, 'host:standalone').dependents).includes('inst:a'));
});

test('cycles terminate and stronger evidence wins over shorter inferred paths', () => {
  const nodes = ['a', 'b', 'c', 'd'].map(id => ({ id, label: id }));
  const edge = (source, target, kind) => ({ id: source + target, source, target, kind });
  const graph = { nodes, edges: [edge('a', 'd', 'inferred'), edge('a', 'b', 'observed'), edge('b', 'c', 'declared'), edge('c', 'd', 'observed'), edge('d', 'a', 'observed')] };
  const dependents = topologyDependencies(graph, 'a', { includeInferred: true }).dependents;
  assert.equal(dependents.length, 3);
  assert.equal(dependents.find(n => n.id === 'd').kind, 'declared');
  assert.equal(dependents.find(n => n.id === 'd').depth, 3);
});

const rawClient = () => ({
  listInstances: async () => [{ name: 'web', type: 'virtual-machine', status: 'Running', location: 'member-a', config: { 'user.secret': 'PRIVATE' }, expanded_devices: { root: { type: 'disk', pool: 'shared', path: '/', source: 'PRIVATE' }, eth0: { type: 'nic', network: 'br0' } }, state: { network: { eth0: { addresses: [{ address: '10.20.0.2', scope: 'global' }] } } } }],
  listNetworks: async () => [{ name: 'br0', type: 'bridge', managed: true, config: { 'user.secret': 'PRIVATE' } }],
  listStoragePools: async () => [{ name: 'shared', driver: 'ceph', config: { source: 'PRIVATE' } }],
  serverInfo: async () => ({ environment: { server_name: 'lab' }, config: { secret: 'PRIVATE' } }),
  getCluster: async () => ({ enabled: true }), listClusterMembers: async () => [{ server_name: 'member-a', status: 'Online', url: 'PRIVATE' }],
  listNetworkForwards: async () => [{ listen_address: '203.0.113.1', ports: [{ protocol: 'tcp', listen_port: '443', target_address: '10.20.0.2', target_port: '443' }] }],
});
const build = (client, extra = {}) => buildTopologySnapshot({ server: { id: 'one', name: 'Lab' }, clientFactory: async () => client, declarations: { list: async () => [] }, ...extra });

test('snapshot exposes safe expanded relationships without raw Incus or load balancer secrets', async () => {
  const data = await build(rawClient(), { loadBalancers: () => [{ name: 'proxy', serverId: 'one', envVars: { TOKEN: 'PRIVATE' }, backends: [{ targets: ['web', 'https://PRIVATE:secret@example.com'] }] }, { name: 'other', serverId: 'two' }] });
  assert.ok(!JSON.stringify(data).includes('PRIVATE'));
  assert.equal(data.instances[0].storage[0].pool, 'shared');
  assert.equal(data.instances[0].location, 'member-a'); assert.deepEqual(data.instances[0].addresses, ['10.20.0.2']);
  assert.equal(data.forwards[0].targetAddress, '10.20.0.2'); assert.equal(data.loadbalancers.length, 1);
});

test('independent source failures and deadlines preserve the rest of the snapshot', async () => {
  const client = rawClient(); client.listStoragePools = async () => { throw new Error('PRIVATE'); };
  client.listClusterMembers = () => new Promise(() => {});
  const data = await build(client, { timeoutMs: 10 });
  assert.equal(data.sources.pools.status, 'unavailable'); assert.equal(data.sources.members.status, 'unavailable');
  assert.equal(data.instances.length, 1); assert.equal(data.forwards.length, 1); assert.ok(!JSON.stringify(data).includes('PRIVATE'));
  const connection = await buildTopologySnapshot({ server: { id: 'one' }, clientFactory: () => new Promise(() => {}), declarations: { list: async () => [] }, timeoutMs: 5 });
  assert.equal(connection.sources.connection.status, 'unavailable');
});

test('forward discovery preserves successes while reporting a failed network', async () => {
  const client = rawClient(); client.listNetworks = async () => ['br0', 'br1'].map(name => ({ name, type: 'bridge', managed: true }));
  const forwards = client.listNetworkForwards;
  client.listNetworkForwards = async name => { if (name === 'br1') throw new Error('PRIVATE'); return forwards(); };
  const data = await build(client); assert.equal(data.sources.forwards.status, 'partial'); assert.equal(data.forwards.length, 1);
});

test('declarations validate URLs and dependencies before persistence', () => {
  for (const url of ['javascript:alert(1)', 'https://user:secret@example.com', 'https://example.com/?token=secret', 'https://example.com/#secret', 123]) assert.ok(validateTopologyService({ label: 'Test', url, dependsOn: ['inst:web'] }).error);
  assert.ok(validateTopologyService({ label: 'Test', dependsOn: ['unknown:web'] }).error);
  assert.ok(validateTopologyService({ label: 'Test', dependsOn: [] }).error);
  assert.deepEqual(validateTopologyService({ label: ' Test ', url: 'https://example.com', dependsOn: ['inst:web', 'inst:web'] }).value, { label: 'Test', url: 'https://example.com/', dependsOn: ['inst:web'] });
});

test('declaration store serializes writes, isolates servers, and preserves corrupt files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'topology-store-')); const path = join(dir, 'services.json');
  const store = createTopologyDeclarationStore(path), value = { label: 'Site', url: '', dependsOn: ['inst:web'] };
  const services = await Promise.all(Array.from({ length: 8 }, () => store.save('one', value)));
  assert.equal((await store.list('one')).length, 8); assert.equal((await store.list('two')).length, 0);
  assert.equal(await store.save('two', value, services[0].id), null); assert.equal(await store.remove('two', services[0].id), false);
  await store.save('one', { ...value, label: 'Changed' }, services[0].id);
  assert.equal((await createTopologyDeclarationStore(path).list('one'))[0].label, 'Changed');
  assert.equal(await store.remove('one', services[0].id), true);
  await writeFile(path, '{broken'); await assert.rejects(store.save('one', value), /could not be read/);
  assert.equal(await readFile(path, 'utf8'), '{broken');
});

test('topology API allows signed-in reads and administrator-only scoped declaration CRUD', async () => {
  const { app } = await makeApp({ clientFactory: rawClient, users: [{ username: 'viewer', role: 'viewer' }, { username: 'operator', role: 'operator' }] });
  const admin = await loggedInAgent(app), viewer = await loggedInAgent(app, 'pw', 'viewer'), operator = await loggedInAgent(app, 'pw', 'operator');
  const one = (await admin.post('/api/servers').send({ name: 'One', apiUrl: 'https://one.test:8443', fingerprint: 'AA' })).body;
  const two = (await admin.post('/api/servers').send({ name: 'Two', apiUrl: 'https://two.test:8443', fingerprint: 'BB' })).body;
  const path = `/api/servers/${one.id}/topology`;
  const response = await viewer.get(path); assert.equal(response.status, 200); assert.equal(response.headers['cache-control'], 'no-store'); assert.equal(response.body.instances.length, 1);
  const value = { label: 'Public site', url: 'https://site.example.com', dependsOn: ['inst:web'] };
  for (const agent of [viewer, operator]) assert.equal((await agent.post(`${path}/services`).send(value)).status, 403);
  const created = await admin.post(`${path}/services`).send(value); assert.equal(created.status, 201);
  const id = created.body.id;
  assert.equal((await admin.put(`${path}/services/${id}`).send({ ...value, dependsOn: [`service:${id}`] })).status, 400);
  assert.equal((await admin.put(`/api/servers/${two.id}/topology/services/${id}`).send(value)).status, 404);
  assert.equal((await admin.delete(`/api/servers/${two.id}/topology/services/${id}`)).status, 404);
  assert.equal((await admin.put(`${path}/services/${id}`).send({ ...value, label: 'Updated' })).status, 200);
  assert.equal((await viewer.get(path)).body.services[0].label, 'Updated');
  assert.equal((await admin.delete(`${path}/services/${id}`)).status, 200);
  assert.equal((await viewer.get(path)).body.services.length, 0);
  assert.equal((await viewer.get('/api/servers/absent/topology')).status, 404);
});

test('declaration revisions compare atomically and are isolated by environment',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'topology-revision-')),store=createTopologyDeclarationStore(join(dir,'services.json')),value={label:'Site',url:'',dependsOn:['inst:web']};
 const initial=await store.view('one');await store.save('two',value);assert.equal((await store.view('one')).revision,initial.revision);
 const results=await Promise.allSettled([store.save('one',value,undefined,initial.revision),store.save('one',value,undefined,initial.revision)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.find(r=>r.status==='rejected').reason.statusCode,412);
 const current=await store.view('one'),id=current.services[0].id;await assert.rejects(store.remove('one',id,initial.revision),e=>e.statusCode===412);await store.save('one',{...value,label:'Updated'},id,current.revision);await assert.rejects(store.save('one',value,id,current.revision),e=>e.statusCode===412);assert.equal((await store.view('one')).services[0].label,'Updated');
});
test('declaration inventory is administrator-only and conditional HTTP writes reject stale revisions',async()=>{
 const f=await makeApp({users:[{username:'viewer',role:'viewer'}]}),admin=await loggedInAgent(f.app),viewer=await loggedInAgent(f.app,'pw','viewer');const server=(await admin.post('/api/servers').send({name:'Lab',apiUrl:'https://lab.test',fingerprint:'AA'})).body,base=`/api/servers/${server.id}/topology/services`;
 assert.equal((await viewer.get(base)).status,403);const initial=await admin.get(base);assert.equal(initial.headers['cache-control'],'no-store');assert.match(initial.body.revision,/^[a-f0-9]{64}$/);
 const value={label:'App',url:'',dependsOn:['inst:web'],expectedRevision:initial.body.revision};assert.equal((await admin.post(base).send({...value,expectedRevision:'bad'})).status,400);const created=await admin.post(base).send(value);assert.equal(created.status,201);assert.equal((await admin.post(base).send(value)).status,412);assert.equal((await admin.put(base+'/'+created.body.id).send({...value,label:'Changed'})).status,412);assert.equal((await admin.delete(base+'/'+created.body.id).send({expectedRevision:initial.body.revision})).status,412);const current=(await admin.get(base)).body;assert.equal((await admin.delete(base+'/'+created.body.id).send({expectedRevision:current.revision})).status,200);
});
