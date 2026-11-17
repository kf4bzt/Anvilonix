import test from 'node:test';
import assert from 'node:assert/strict';
import {readTopology} from '../lib/topology.js';
import {topologyFixture} from './fixtures/topology.js';
import {topologyDependencies} from '../public/workspace/topologyGraph.js';
import {mapTopologyAlerts,alertContextFreshness} from '../public/workspace/topologyAlertContext.js';
const client=(snapshot,alerts={status:'unavailable',items:[]})=>({request:async p=>p.endsWith('/alert-context')?alerts:snapshot});
test('topology projects safe read-only evidence, unknown resources and source gaps',async()=>{
 const calls=[],c=client(topologyFixture()),g=await readTopology({request:async(p,o)=>{calls.push({p,o});return c.request(p);}},'lab');
 assert.ok(calls.every(c=>!c.o.method));assert.equal(calls[0].p,'/api/servers/lab/topology');assert.ok(!JSON.stringify(g).includes('do-not-copy'));assert.equal(g.sources.pools.status,'unavailable');assert.equal(g.nodes.find(n=>n.id==='pool:default').known,false);
 const strict=topologyDependencies(g,'inst:web'),inferred=topologyDependencies(g,'inst:web',{includeInferred:true});assert.ok(strict.dependents.some(n=>n.id==='service:app'&&n.kind==='declared'));assert.ok(!strict.dependents.some(n=>n.id==='lb:proxy'));assert.ok(inferred.dependents.some(n=>n.id==='lb:proxy'&&n.kind==='inferred'));
});
test('alert failure leaves topology usable with unavailable coverage',async()=>{const g=await readTopology({request:async p=>{if(p.endsWith('/alert-context'))throw Error('private upstream');return topologyFixture();}},'lab');assert.equal(alertContextFreshness(g.alerts),'unavailable');assert.equal(g.alerts.items.length,0);});
test('alert mapping uses exact supported subjects and reports stale evidence',async()=>{const g=await readTopology(client(topologyFixture(),{status:'available',evaluatedAt:'2020-01-01',completedAt:'2020-01-01',items:[{key:'one',rule:'instance-down',subject:'web',title:'signal'},{key:'two',rule:'unsupported',subject:'web',title:'secret title'}]}),'lab');assert.equal(mapTopologyAlerts(g,g.alerts).byNode.get('inst:web').length,1);assert.equal(mapTopologyAlerts(g,g.alerts).unmatched.length,1);assert.equal(alertContextFreshness(g.alerts),'stale');});
test('topology refuses unsupported and oversized inventories rather than silently truncating',async()=>{await assert.rejects(()=>readTopology(client({}), 'lab'),/unsupported/);const s=topologyFixture();s.instances=Array(301).fill(s.instances[0]);await assert.rejects(()=>readTopology(client(s),'lab'),/too large/);s.instances=[];s.services=[{id:'x',label:'x',dependsOn:Array(2001).fill('inst:web')}];await assert.rejects(()=>readTopology(client(s),'lab'),/too many/);});
