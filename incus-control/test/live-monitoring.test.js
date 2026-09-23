import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { bytes, cpuCount, workload, collectFleet } from '../lib/liveMonitoring.js';
import { liveMonitoringRoutes } from '../routes/liveMonitoring.js';
import { createIncusClient } from '../lib/incusClient.js';

test('inherited limits, pin overlap, percent memory and renamed root device', () => {
  assert.equal(bytes('1GiB'),1024**3);assert.equal(bytes('1GB'),1e9);assert.equal(bytes('bad'),null);
  assert.equal(cpuCount('0-3,2-5,8'),7);assert.equal(cpuCount('4'),4);assert.equal(cpuCount('4-2'),null);
  const w=workload({name:'app',status:'Running',type:'container',config:{},expanded_config:{'image.type':'oci','limits.cpu':'0-3','limits.memory':'25%'},expanded_devices:{disk0:{type:'disk',path:'/',size:'2GiB'}},state:{cpu:{usage:2e9},memory:{usage:128},disk:{disk0:{usage:50}}}}, {id:'n',name:'node',memoryTotal:1024},'scope');
  assert.equal(w.kind,'oci');assert.equal(w.cpuAllocated,4);assert.equal(w.memoryAllocated,256);assert.equal(w.diskUsed,50);assert.equal(w.cpuSeconds,2);
  assert.equal(workload({name:'empty'},null,'s').memoryUsed,null);
  assert.equal(workload({name:'stopped',status:'Stopped',state:{memory:{usage:10},cpu:{usage:100}}},null,'s').cpuSeconds,null);
});

test('all projects requested without changing existing instance listing', async () => {
  const paths=[]; const c=createIncusClient({request:async ({path})=>{paths.push(path);return {statusCode:200,json:{metadata:[]}};}});
  await c.listInstances();await c.listMonitoringInstances();
  assert.deepEqual(paths,['/1.0/instances?recursion=2','/1.0/instances?recursion=2&all-projects=true']);
});

test('cluster targets, shared storage deduplication, project identity and partial failure', async () => {
  const calls=[];
  const c={getCluster:async()=>({enabled:true}),listClusterMembers:async()=>[{server_name:'a',url:'https://a',status:'Online'},{server_name:'b',url:'https://b',status:'Offline'}],listMonitoringInstances:async()=>[{name:'same',project:'one',location:'a',status:'Running'},{name:'same',project:'two',location:'b',status:'Stopped'}],listStoragePools:async()=>[{name:'remote',driver:'ceph'},{name:'local',driver:'zfs'}],getResources:async target=>{if(target==='b')throw Error('secret upstream detail');return {cpu:{total:8},memory:{total:100,used:40}};},storagePoolResources:async(name,target)=>{calls.push([name,target]);return {space:{total:200,used:100}};}};
  const data=await collectFleet({servers:[{id:'s',name:'one'},{id:'duplicate',name:'two'}],clientFactory:async()=>c});
  assert.equal(data.nodes.length,2);assert.equal(data.storage.length,3);assert.equal(data.workloads.length,2);
  assert.notEqual(data.workloads[0].id,data.workloads[1].id);
  assert.equal(data.nodes.find(n=>n.name==='b').memoryUsed,null);
  assert.ok(data.servers[0].errors.length);assert.ok(!JSON.stringify(data).includes('secret upstream'));
  assert.equal(calls.filter(([name,target])=>name==='remote'&&target==='b').length,0);
});

test('failed cluster discovery stays visibly unavailable',async()=>{
  const data=await collectFleet({servers:[{id:'s',name:'node'}],clientFactory:async()=>({getCluster:async()=>{throw Error('offline');}})});
  assert.equal(data.nodes.length,0);assert.equal(data.servers[0].errors.length,1);
});

test('dedicated token, fail closed, cache and no token authorization of other routes',async()=>{
  const token='t'.repeat(32);let calls=0;
  const args={getServerStore:()=>({list:async()=>{calls++;return [];}}),clientFactory:async()=>({}),token};
  const app=express();app.use(liveMonitoringRoutes(args));app.use('/api',(_req,res)=>res.sendStatus(401));
  await request(app).get('/api/integrations/monitoring/v1/snapshot').expect(401);
  await request(app).get('/api/integrations/monitoring/v1/snapshot').set('Authorization','Bearer bad').expect(401);
  const responses=await Promise.all(Array.from({length:3},()=>request(app).get('/api/integrations/monitoring/v1/snapshot').set('Authorization',`Bearer ${token}`).expect(200)));
  assert.equal(calls,1);assert.equal(responses[0].body.schemaVersion,1);
  await request(app).post('/api/instances').set('Authorization',`Bearer ${token}`).expect(401);
  const disabled=express();disabled.use(liveMonitoringRoutes({...args,token:''}));
  await request(disabled).get('/api/integrations/monitoring/v1/snapshot').expect(503);
});
