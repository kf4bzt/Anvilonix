import test from 'node:test';
import assert from 'node:assert/strict';
import {poolVolumes,collectFleet} from '../lib/liveMonitoring.js';
import {createIncusClient} from '../lib/incusClient.js';
test('volume usage is distinct from quotas; unknown snapshots and image capacity stay unknown',()=>{
 const rows=poolVolumes([{name:'data',type:'custom',project:'one',config:{size:'10GiB'},state:{usage:{used:0}},snapshots:[{name:'daily'}]},{name:'image',type:'image'}],{config:{'volume.size':'20GiB'}});
 assert.equal(rows[0].used,0);assert.equal(rows[0].capacity,10*1024**3);
 assert.equal(rows[1].used,null);assert.equal(rows[1].capacity,null);assert.equal(rows[2].capacity,null);
});
test('workload lookup respects project and member',()=>{
 const rows=poolVolumes([{name:'app',type:'container',project:'two',location:'b'}],{},[{name:'app',project:'one',location:'b',expanded_devices:{root:{type:'disk',path:'/',size:'9GiB'}},state:{disk:{root:{usage:99}}}},{name:'app',project:'two',location:'b',expanded_devices:{root:{type:'disk',path:'/',size:'2GiB'}},state:{disk:{root:{usage:5}}}}]);
 assert.equal(rows[0].used,5);assert.equal(rows[0].capacity,2*1024**3);
});
test('volume URL escapes pool and target and includes all projects',async()=>{
 let path;const c=createIncusClient({request:async r=>{path=r.path;return {json:{metadata:[]}};}});
 await c.listMonitoringVolumes('a/b','node x');assert.equal(path,'/1.0/storage-pools/a%2Fb/volumes?recursion=2&all-projects=true&target=node%20x');
});
test('lvmcluster counted once, pending pool skipped and detail failures fall back visibly',async()=>{
 const calls=[];const c={getCluster:async()=>({enabled:true}),listClusterMembers:async()=>[{server_name:'a',status:'Online'},{server_name:'b',status:'Online'}],getResources:async()=>({}),listMonitoringInstances:async()=>[],listStoragePools:async()=>[{name:'shared',driver:'lvmcluster',status:'Created'},{name:'pending',driver:'dir',status:'Pending'}],storagePoolResources:async()=>({space:{used:10,total:100}}),listMonitoringVolumes:async(p,t,r)=>{calls.push([p,t,r]);if(r!==1)throw Error('secret');return [{name:'data',type:'custom',config:{size:'1GiB'}}];}};
 const data=await collectFleet({servers:[{id:'s',name:'server'}],clientFactory:async()=>c});
 assert.equal(data.storage.length,3);assert.equal(calls.length,2);assert.equal(data.storage[0].shared,true);assert.match(data.storage[0].volumeStatus,/Partial/);assert.equal(data.storage[1].volumeStatus,'Pool is Pending');assert.equal(data.servers[0].errors.length,0);
});

test('live lvmcluster response: zero total is unknown capacity, null snapshots are valid',()=>{
 const live={name:'unraid-storage-test',type:'container',project:'default',location:'',config:{'block.filesystem':'ext4'},snapshots:null,state:{usage:{total:0,used:561684480}}};
 const rows=poolVolumes([live],{});
 assert.equal(rows.length,1);assert.equal(rows[0].used,561684480);assert.equal(rows[0].capacity,null);
 const configured=poolVolumes([{...live,config:{size:'10GiB'}}],{});
 assert.equal(configured[0].capacity,10*1024**3);
});
