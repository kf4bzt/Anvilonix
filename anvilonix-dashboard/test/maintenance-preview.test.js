import test from 'node:test';
import assert from 'node:assert/strict';
import {maintenanceOptions,readMaintenancePreview,buildMaintenancePreview} from '../lib/maintenancePreview.js';
import {readTopology} from '../lib/topology.js';
import {topologyFixture} from './fixtures/topology.js';
const client=(s=topologyFixture(),alerts={status:'unavailable',items:[]})=>({request:async p=>p.endsWith('/alert-context')?alerts:s});
test('maintenance options reject malformed targets and ambiguous inference flags',()=>{
 assert.deepEqual(maintenanceOptions({nodeId:'net:incusbr0'}),{nodeId:'net:incusbr0',includeInferred:false});
 for(const q of [{},{nodeId:['inst:web']},{nodeId:'service:x'},{nodeId:'host:x\n'},{nodeId:'pool:x',includeInferred:['true']},{nodeId:'net:x',includeInferred:'yes'}])assert.throws(()=>maintenanceOptions(q));
});
test('maintenance reads a fresh graph and projects pool and network impact without writes or secrets',async()=>{
 const calls=[],c=client(),read={request:async(p,o)=>{calls.push({p,o});return c.request(p,o);}};
 for(const nodeId of ['net:incusbr0','pool:default','host:standalone','inst:web']){
  const p=await readMaintenancePreview(read,'lab',{nodeId});assert.equal(p.readOnly,true);assert.equal(p.target.id,nodeId);assert.ok(p.workloads.some(w=>w.name==='web'));assert.ok(p.dependents.some(w=>w.id==='service:app'));assert.equal(p.loadedInventoryComplete,false);assert.equal(p.recovery.status,'unassessed');assert.equal(p.action,null);assert.ok(!JSON.stringify(p).includes('do-not-copy'));
 }
 assert.equal(calls.filter(c=>c.p.endsWith('/topology')).length,4);assert.ok(calls.every(c=>!c.o.method));
});
test('maintenance distinguishes inferred paths, cycles, alerts and unknown placement',async()=>{
 const s=topologyFixture();s.clusterEnabled=true;s.members=[{name:'member-a',status:'Online'}];s.sources.members={status:'available'};
 const g=await readTopology(client(s,{status:'partial',evaluatedAt:'2020-01-01',completedAt:'2020-01-01',items:[{key:'web',rule:'instance-down',subject:'web',title:'signal'},{key:'external',rule:'other',subject:'web',title:'unmapped'}]}),'lab');
 const a=buildMaintenancePreview(g,{nodeId:'inst:web'}),b=buildMaintenancePreview(g,{nodeId:'inst:web',includeInferred:true});assert.ok(!a.dependents.some(n=>n.id==='lb:proxy'));assert.equal(b.dependents.find(n=>n.id==='lb:proxy').evidence,'inferred');assert.equal(a.alerts.affected[0].title,'signal');assert.equal(a.alerts.unmatched.length,1);assert.equal(a.alerts.freshness,'stale');assert.equal(a.action.kind,'move');
 const host=buildMaintenancePreview(g,{nodeId:'host:member-a'});assert.equal(host.unknownPlacement.length,1);assert.equal(host.loadedInventoryComplete,false);assert.equal(host.action.kind,'evacuate');
 g.edges.push({id:'cycle',source:'service:app',target:'inst:web',kind:'declared',label:'Cycle',evidence:[]});assert.ok(!buildMaintenancePreview(g,{nodeId:'inst:web'}).dependents.some(n=>n.id==='inst:web'));
});
test('maintenance rejects disappeared nodes and shows unconfirmed resources without evacuation hints',async()=>{
 const g=await readTopology(client(),'lab');assert.throws(()=>buildMaintenancePreview(g,{nodeId:'net:gone'}),e=>e.statusCode===503);for(const s of Object.values(g.sources))s.status='available';assert.throws(()=>buildMaintenancePreview(g,{nodeId:'net:gone'}),e=>e.statusCode===404);assert.throws(()=>buildMaintenancePreview(g,{nodeId:'service:app'}),e=>e.statusCode===400);
 const p=buildMaintenancePreview(g,{nodeId:'pool:default'});assert.equal(p.target.known,false);assert.equal(p.action,null);assert.ok(p.unknownResources.length);g.generatedAt='2020-01-01';assert.equal(buildMaintenancePreview(g,{nodeId:'inst:web'}).snapshotFreshness,'stale');
});
test('maintenance rejects excessively deep evidence rather than truncating scope',async()=>{
 const g=await readTopology(client(),'lab');g.nodes=Array.from({length:80},(_,i)=>({id:'inst:n'+i,type:'instance',label:'n'+i,known:true,data:{status:'Running'}}));g.edges=g.nodes.slice(1).map((n,i)=>({id:'edge'+i,source:g.nodes[i].id,target:n.id,kind:'observed',label:'dependency',evidence:[]}));assert.throws(()=>buildMaintenancePreview(g,{nodeId:'inst:n0'}),e=>e.statusCode===502&&/too complex/.test(e.message));
});
test('host-scoped parent interfaces can be previewed as unconfirmed networks',async()=>{
 const s=topologyFixture();s.instances[0].nics=[{name:'eth0',parent:'br-host'}];const g=await readTopology(client(s),'lab'),node=g.nodes.find(n=>n.id.startsWith('iface:'));const options=maintenanceOptions({nodeId:node.id});const p=buildMaintenancePreview(g,options);assert.equal(p.target.type,'network');assert.equal(p.target.known,false);assert.ok(p.workloads.some(w=>w.name==='web'));assert.equal(p.action,null);
});
