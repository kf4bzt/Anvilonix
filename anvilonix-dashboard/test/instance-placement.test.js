import test from 'node:test';
import assert from 'node:assert/strict';
import {collect} from '../lib/aggregate.js';
import {placementKey,placementOptions,filterInstances,searchItems} from '../public/workspace/model.js';
const instances=[
  {serverId:'a',serverName:'Cluster A',name:'web',host:'node1',status:'Running',type:'container'},
  {serverId:'a',serverName:'Cluster A',name:'db',host:'node2',status:'Stopped',type:'virtual-machine'},
  {serverId:'b',serverName:'Cluster B',name:'web',host:'node1',status:'Running',type:'virtual-machine'},
  {serverId:'a',serverName:'Cluster A',name:'unknown',host:null,status:'Stopped',type:'container'},
];
test('host filters bind to connection identity and compose with instance type and state',()=>{
  const key=placementKey(instances[0]);
  assert.deepEqual(filterInstances(instances,'all',key).map(i=>i.name),['web']);
  assert.deepEqual(filterInstances(instances,'vm',key),[]);
  assert.deepEqual(filterInstances(instances,'running').map(i=>i.serverId),['a','b']);
  assert.equal(filterInstances(instances,'container').length,2);
  assert.equal(filterInstances(instances,'all',placementKey({serverId:'missing',host:'node1'})).length,0);
});
test('unknown placement is distinct from a reported host and options remain scoped',()=>{
  const rows=[...instances,instances[0]],options=placementOptions(rows);
  assert.equal(options.length,4);
  assert.equal(options.filter(o=>o.label.endsWith('/ node1')).length,2);
  assert.equal(options.filter(o=>o.label.endsWith('/ Host not reported')).length,1);
  assert.deepEqual(filterInstances(instances,'all',placementKey(instances[3])).map(i=>i.name),['unknown']);
});
test('host search uses literal case-insensitive matching alongside connection and instance names',()=>{
  const snapshot={fleet:{data:[{id:'a',name:'Cluster A',instances:instances.filter(i=>i.serverId==='a')},{id:'b',name:'Cluster B',instances:instances.filter(i=>i.serverId==='b')}]}};
  assert.equal(searchItems(snapshot,[],'NODE1').length,2);
  assert.equal(searchItems(snapshot,[],'Cluster B').length,1);
  assert.equal(searchItems(snapshot,[],'[').length,0);
  assert.equal(searchItems(snapshot,[],'null').length,0);
});
test('fleet projection keeps only bounded reported hosts without copying raw settings or adding upstream requests',async()=>{
  const calls=[];
  const result=await collect({control:{request:async path=>{
    calls.push(path);
    if(path==='/api/servers')return [{id:'a',name:'Cluster A'}];
    if(path.endsWith('/instances'))return [{name:'web',host:' node1 ',config:{password:'private'}},{name:'db',host:{token:'private'}},{name:'large',host:'x'.repeat(129)},{name:'missing'}];
    if(path==='/api/alerts')return {active:[]};
    return [];
  }}});
  assert.deepEqual(result.fleet.data[0].instances.map(i=>i.host),['node1',null,null,null]);
  assert.ok(!JSON.stringify(result).includes('private'));
  assert.deepEqual(calls.sort(),['/api/alerts','/api/operations/audit?limit=20','/api/servers','/api/servers/a/instances'].sort());
});
