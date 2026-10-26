import test from 'node:test';
import assert from 'node:assert/strict';
import {backupCoverage,sizeBytes} from '../lib/backupCoverage.js';
const GiB=1024**3,source={id:'s',apiUrl:'https://incus:8443',fingerprint:'pin'};
const fixture=()=>({getInstance:async()=>({type:'virtual-machine',location:'node',config:{'volatile.uuid':'u'},expanded_devices:{root:{type:'disk',path:'/',pool:'work',size:'40GiB'},data:{type:'disk',pool:'work',source:'longhorn',dependent:'true'}}}),getServerInfo:async()=>({api_extensions:['dependent'],environment:{server_version:'7.4'},config:{'storage.backups_volume':'data/staging'}}),listSnapshots:async()=>[],getStorageVolume:async(pool,type,name)=>({config:name==='longhorn'?{size:String(200*GiB)}:{}}),listStorageVolumeSnapshots:async()=>[],getStoragePoolResources:async()=>({space:{total:3000*GiB,used:0}}),getStorageVolumeState:async()=>({usage:{used:0}})});
const plan=(client=fixture(),extra={})=>backupCoverage({client,source,instance:'vm',destinationCapacity:async()=>({available:55*GiB,total:100*GiB}),...extra});
test('full attached-disk plan exceeds capacity while system plan explicitly excludes data',async()=>{
 const full=await plan();assert.equal(full.canStart,false);assert.ok(full.boundBytes>240*GiB);
 const system=await plan(fixture(),{scope:'system',includeSnapshots:false});assert.equal(system.canStart,true);assert.equal(system.disks.find(d=>d.name==='data').included,false);assert.ok(system.warnings.some(w=>w.includes('partial')));assert.ok(system.boundBytes>40*GiB);
});
test('revision binds devices, UUID, snapshots and coverage, not fluctuating free space',async()=>{
 const a=await plan(fixture(),{scope:'system'}),client=fixture();client.getInstance=async()=>({...(await fixture().getInstance()),config:{'volatile.uuid':'different'}});
 assert.notEqual((await plan(client,{scope:'system'})).revision,a.revision);
 assert.notEqual((await plan(fixture(),{scope:'system',includeSnapshots:false})).revision,a.revision);
 assert.equal((await plan(fixture(),{scope:'system',destinationCapacity:async()=>({available:54*GiB,total:100*GiB})})).revision,a.revision);
});
test('unknown disk bounds, old dependent semantics and unknown staging fail closed',async()=>{
 let c=fixture();c.getInstance=async()=>({...(await fixture().getInstance()),expanded_devices:{root:{type:'disk',pool:'work',path:'/'}}});assert.equal((await plan(c,{scope:'system'})).canStart,false);
 c=fixture();c.getServerInfo=async()=>({environment:{server_version:'6.0'},config:{}});assert.equal((await plan(c,{scope:'system'})).canStart,false);
 c=fixture();c.getStoragePoolResources=async()=>({space:{total:2*GiB,used:GiB}});assert.equal((await plan(c,{scope:'system'})).canStart,false);
});
test('snapshot history contributes its full conservative capacity',async()=>{
 const c=fixture();c.listSnapshots=async()=>[{name:'s1',devices:{root:{type:'disk',path:'/',size:'80GiB'}}},{name:'s2',devices:{root:{type:'disk',path:'/',size:'40GiB'}}}];const p=await plan(c,{scope:'system'});assert.equal(p.disks[0].snapshots,2);assert.equal(p.canStart,false);
});
test('strict size parsing rejects invalid and unsafe values',()=>{assert.equal(sizeBytes('200GiB'),200*GiB);for(const v of ['0','-1','1e20','unknown','999999999999999999999'])assert.equal(sizeBytes(v),null);});

test('stateful snapshots and unknown historical limits cannot pass review',async()=>{
 const c=fixture();c.listSnapshots=async()=>[{name:'old',stateful:true,devices:{root:{type:'disk',path:'/',size:'1GiB'}}}];assert.ok((await plan(c,{scope:'system'})).blockers.some(x=>x.includes('Stateful')));
 c.listSnapshots=async()=>[{name:'old'}];assert.ok((await plan(c,{scope:'system'})).blockers.some(x=>x.includes('Historical')));assert.equal((await plan(c,{scope:'system',includeSnapshots:false})).canStart,true);
});

test('removed or rebound source connections cannot use a queued review',async()=>{
 for(const current of [null,{...source,type:'incus',apiUrl:'https://other:8443'},{...source,type:'incus',fingerprint:'changed'}])await assert.rejects(plan(fixture(),{scope:'system',resolveSource:async()=>current}),e=>e.backupDeferred);
 const p=await plan(fixture(),{scope:'system',resolveSource:async()=>({...source,type:'incus'})});assert.equal(p.canStart,true);
});

test('full coverage never claims independent attached volumes are included',async()=>{
 const c=fixture();c.getInstance=async()=>{const i=await fixture().getInstance();delete i.expanded_devices.data.dependent;return i;};const full=await plan(c);assert.equal(full.canStart,false);assert.equal(full.disks.find(d=>d.name==='data').included,false);assert.ok(full.blockers.some(b=>b.includes('not marked dependent')));assert.ok(full.boundBytes<50*GiB);const partial=await plan(c,{scope:'system',includeSnapshots:false});assert.equal(partial.canStart,true);assert.equal(partial.disks.find(d=>d.name==='data').included,false);
});
test('dependent backup capability is advertised explicitly, never assumed from version numbers',async()=>{
 const c=fixture();c.getServerInfo=async()=>({environment:{server_version:'7.4'},config:{'storage.backups_volume':'data/staging'}});assert.equal((await plan(c,{scope:'system'})).canStart,false);
});

test('explicit S3 transfer ceiling preserves unbounded snapshot coverage without inventing disk quotas',async()=>{
 const c=fixture();c.getInstance=async()=>({...(await fixture().getInstance()),expanded_devices:{root:{type:'disk',pool:'work',path:'/'}}});c.listSnapshots=async()=>[{name:'old',devices:{root:{type:'disk',pool:'work',path:'/'}}}];
 c.getServerInfo=async()=>({api_extensions:['direct_backup']});const options={scope:'full',destinationMode:'s3'};
 assert.equal((await plan(c,options)).canStart,false);
 const p=await plan(c,{...options,archiveLimitGiB:32});assert.equal(p.canStart,true);assert.equal(p.boundKind,'transfer-limit');assert.equal(p.boundBytes,32*GiB);assert.equal(p.disks[0].bytes,null);assert.equal(p.disks[0].snapshots,1);assert.ok(p.warnings.some(w=>w.includes('not guaranteed to fit')));
 assert.notEqual(p.revision,(await plan(c,{...options,archiveLimitGiB:64})).revision);
 await assert.rejects(plan(c,{scope:'full',destinationMode:'local',archiveLimitGiB:32}),e=>e.statusCode===400);
 for(const limit of [0,-1,313,1.5,'32'])await assert.rejects(plan(c,{...options,archiveLimitGiB:limit}),e=>e.statusCode===400);
});
test('transfer ceilings never bypass excluded data, unsupported direct streaming or stateful snapshot review',async()=>{
 const c=fixture();c.getInstance=async()=>{const i=await fixture().getInstance();delete i.expanded_devices.data.dependent;return i;};
 assert.ok((await plan(c,{destinationMode:'s3',archiveLimitGiB:32})).blockers.some(x=>x.includes('not marked dependent')));
 c.listSnapshots=async()=>[{name:'memory',stateful:true}];assert.ok((await plan(c,{scope:'system',destinationMode:'s3',archiveLimitGiB:32})).blockers.some(x=>x.includes('Stateful')));
 c.getServerInfo=async()=>({api_extensions:[]});assert.ok((await plan(c,{scope:'system',destinationMode:'s3',archiveLimitGiB:32})).blockers.some(x=>x.includes('direct backup')));
});
