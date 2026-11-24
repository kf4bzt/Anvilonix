import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBackupStore} from '../lib/backupStore.js';
import {createBackupSafety,assessHost,preflightIncus} from '../lib/backupSafety.js';
const healthy=()=>({memory:{total:16*1024**3,used:4*1024**3},cpu:{total:4},load:{average1min:0.1}});
const client={getInstance:async()=>({location:'node3'}),getResources:async target=>{assert.equal(target,'node3');return healthy();}};
const args={source:{id:'s',type:'incus'},instance:'app',client};
async function setup(t,extra={}){const dir=await mkdtemp(join(tmpdir(),'backup-safety-'));t.after(()=>rm(dir,{recursive:true,force:true}));const store=createBackupStore(join(dir,'backups.json'));return {store,safety:createBackupSafety({store,cooldownMs:0,...extra})};}
test('headroom and load guards reject pressure, invalid and missing metrics',()=>{
 assert.ok(assessHost(healthy()).headroomBytes>0);
 for(const r of [{}, {...healthy(),load:{}},{...healthy(),memory:{total:16*1024**3,used:15*1024**3}},{...healthy(),load:{average1min:4}},{...healthy(),cpu:{total:0}}])assert.throws(()=>assessHost(r),e=>e.backupDeferred);
});
test('preflight reads the actual instance member and rejects movement/unreachable metrics',async()=>{
 assert.equal((await preflightIncus(args)).host,'node3');let n=0;
 await assert.rejects(preflightIncus({...args,client:{...client,getInstance:async()=>({location:++n===1?'node3':'node4'})}}),e=>e.backupDeferred);
 await assert.rejects(preflightIncus({...args,client:{...client,getResources:async()=>{throw Error('secret-url');}}}),e=>e.backupDeferred&&!e.message.includes('secret-url'));
});
test('all callers serialize with persisted cooldown and a fresh resource check',async t=>{
 let now=1000,active=0,max=0;const delays=[];const {store,safety}=await setup(t,{clock:()=>now,cooldownMs:60000,sleep:async ms=>{delays.push(ms);now+=ms;}});
 const work=async()=>{active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,10));active--;return {ok:true};};
 const results=await Promise.all([safety.run(args,work),safety.run(args,work),safety.run(args,work)]);
 assert.equal(results.length,3);assert.equal(max,1);assert.deepEqual(delays,[60000,60000]);assert.equal((await store.getBackupSafety()).lease,undefined);
});
test('pressure defers without dispatch or lease, allowing the next healthy caller',async t=>{
 const {store,safety}=await setup(t);let called=0;
 await assert.rejects(safety.run({...args,client:{...client,getResources:async()=>({})}},async()=>called++),e=>e.backupDeferred);
 assert.equal(called,0);assert.equal((await store.getBackupSafety()).lease,undefined);await safety.run(args,async()=>called++);assert.equal(called,1);
});
test('uncertain export blocks queued work and survives engine recreation without replay',async t=>{
 const {store,safety}=await setup(t);let called=0;
 const first=safety.run(args,async()=>{called++;throw Error('network timeout');});
 const next=safety.run(args,async()=>called++);
 await assert.rejects(first,e=>e.backupUncertain);await assert.rejects(next,e=>e.backupDeferred);assert.equal(called,1);
 const restarted=createBackupSafety({store,cooldownMs:0});assert.equal((await restarted.status()).blocked,true);
 await assert.rejects(restarted.run(args,async()=>called++),e=>e.backupDeferred);assert.equal(called,1);
});
test('storage headroom failure prevents source inspection and export',async t=>{
 const {safety}=await setup(t,{checkStorage:async()=>{throw Object.assign(Error('Storage reserve'),{backupDeferred:true});}});
 await assert.rejects(safety.run({...args,client:{}},async()=>assert.fail('must not export')),e=>e.backupDeferred);
});
test('backup and recovery admission exclude each other atomically',async t=>{
 const {store,safety}=await setup(t);
 await store.claimBackupExport({id:'lease',instance:'a'});
 await assert.rejects(store.recordRestore({requestId:'r',username:'a'}),/backup export/);
 await store.finishBackupExport('lease',0);
 await store.recordRestore({requestId:'r',username:'a'});
 await assert.rejects(safety.run(args,async()=>assert.fail('must not export')),e=>e.backupDeferred);
 await assert.rejects(store.claimBackupExport({id:'another'}),e=>e.backupDeferred);
});

test('attached custom volume defers before export or lease, without silently dropping data',async t=>{
 const {store,safety}=await setup(t);let exported=false;
 const withData={...client,getInstance:async()=>({location:'node3',expanded_devices:{root:{type:'disk',path:'/',pool:'local'},data:{type:'disk',pool:'local',source:'longhorn-data'}}})};
 await assert.rejects(safety.run({...args,client:withData},async()=>{exported=true;}),e=>e.backupDeferred&&/scope and capacity review/.test(e.message));
 assert.equal(exported,false);assert.equal((await store.getBackupSafety()).lease,undefined);
 await safety.run(args,async()=>{exported=true;});assert.equal(exported,true);
});
test('custom volume added during resource check also defers',async()=>{
 let reads=0;const changing={...client,getInstance:async()=>({location:'node3',expanded_devices:++reads===1?{}:{data:{type:'disk',path:'/data',pool:'local',source:'app-data'}}})};
 await assert.rejects(preflightIncus({...args,client:changing}),e=>e.backupDeferred);
});
test('root disk and Incus agent configuration disk remain eligible',async()=>{
 const simple={...client,getInstance:async()=>({location:'node3',expanded_devices:{root:{type:'disk',path:'/',pool:'local'},agent:{type:'disk',source:'agent:config'}}})};
 assert.equal((await preflightIncus({...args,client:simple})).host,'node3');
});

test('reviewed jobs recheck capacity after queueing and again after host inspection',async t=>{
 let checks=0,exports=0;const {store,safety}=await setup(t,{reviewCoverage:async()=>({canStart:++checks===1,revision:'review'})});
 await assert.rejects(safety.run({...args,coverageReview:{scope:'system',includeSnapshots:false,revision:'review'}},async()=>exports++),e=>e.backupDeferred);assert.equal(checks,2);assert.equal(exports,0);assert.equal((await store.getBackupSafety()).lease,undefined);
});
test('stale reviews and missing review providers cannot bypass custom disk guard',async t=>{
 for(const extra of [{},{reviewCoverage:async()=>({canStart:true,revision:'changed'})}]){const {store,safety}=await setup(t,extra);await assert.rejects(safety.run({...args,coverageReview:{revision:'review'}},async()=>assert.fail('must not export')),e=>e.backupDeferred);assert.equal((await store.getBackupSafety()).lease,undefined);}
});

test('custom-volume exports share the instance export lease and revalidate their own resource',async()=>{
 const calls=[],store={getBackupSafety:async()=>({}),listRestores:async()=>[],claimBackupExport:async l=>calls.push(['claim',l.instance]),finishBackupExport:async()=>calls.push(['finish'])};let reviewed=0;
 const safety=createBackupSafety({store,cooldownMs:0});
 await safety.run({source:{id:'s',type:'incus'},instance:'volume-data',destinationMode:'s3',resourceReview:{verify:async()=>{reviewed++;},host:async()=>({host:'node'})}},async()=>calls.push(['work']));
 assert.equal(reviewed,2);assert.deepEqual(calls.map(c=>c[0]),['claim','work','finish']);
 const blocked=createBackupSafety({store:{...store,getBackupSafety:async()=>({lease:{id:'existing-instance-export'}})}});await assert.rejects(blocked.run({source:{id:'s'},instance:'volume-data',destinationMode:'s3',resourceReview:{verify:async()=>{},host:async()=>({host:'node'})}},async()=>assert.fail('must not run')),e=>e.backupDeferred);
});

test('an operator can release a leftover lock: only the named one, never one this process holds, with an audit trail',async t=>{
 const {store,safety}=await setup(t);
 await assert.rejects(safety.release({leaseId:'x',username:'admin',note:'checked'}),/No backup lock is held/);
 await store.claimBackupExport({id:'left',sourceId:'src',instance:'linkwarden',startedAt:'2026-11-05T19:11:04.734Z',observation:{host:'incus-lab02'}});
 assert.equal((await safety.status()).blocked,true);
 assert.equal((await safety.status()).active.leaseId,'left');
 await assert.rejects(safety.release({leaseId:'other',username:'admin',note:'checked'}),/lock changed/);
 const release=await safety.release({leaseId:'left',username:'admin',note:'incus operation list empty on incus-lab02'});
 assert.equal(release.instance,'linkwarden');assert.equal(release.host,'incus-lab02');assert.equal(release.username,'admin');
 const after=await safety.status();
 assert.equal(after.blocked,false);assert.equal(after.active,null);assert.equal(after.lastRelease.leaseId,'left');
 let ran=0;await safety.run({source:{id:'src',type:'docker'},instance:'next'},async()=>ran++);assert.equal(ran,1);
 assert.equal((await safety.status()).lastRelease.leaseId,'left'); // a later export keeps the audit
});

test('a lock held by an export running in this process cannot be released',async t=>{
 const {safety}=await setup(t);let finish;
 const running=safety.run({source:{id:'src',type:'docker'},instance:'busy'},()=>new Promise(r=>{finish=r;}));
 for(let n=0;n<50&&!(await safety.status()).active;n++)await new Promise(r=>setTimeout(r,5));
 const {active}=await safety.status();
 await assert.rejects(safety.release({leaseId:active.leaseId,username:'admin',note:'checked'}),/still running in this process/);
 finish();await running;
});

test('a deliberate stop releases the lock only after Incus confirms the export ended',async t=>{
 const stop=()=>Object.assign(Error('S3 streaming backup did not verify: Streaming archive exceeds its reviewed bound (5 GiB)'),{localStop:true,stopReason:'Streaming archive exceeds its reviewed bound (5 GiB)'});
 const incusArgs=(running)=>({source:{id:'src',type:'incus'},instance:'linkwarden',client:{getInstance:async()=>({location:'lab02'}),getResources:async()=>({memory:{total:64*1024**3,used:8*1024**3},cpu:{total:4},load:{average1min:0.1}}),getOperations:async()=>({running:running()})}});
 // Incus still exporting on the first check, then done.
 {const {store,safety}=await setup(t,{sleep:async()=>{},settleIntervalMs:1});let checks=0;
  await assert.rejects(safety.run(incusArgs(()=>++checks<2?[{status:'Running',description:'Backing up instance'}]:[]),async()=>{throw stop();}),e=>!e.backupUncertain&&!e.backupDeferred&&/Export stopped: Streaming archive exceeds its reviewed bound \(5 GiB\)\. Incus confirmed no export is running/.test(e.message));
  assert.equal((await store.getBackupSafety()).lease,undefined);
  let ran=0;await safety.run({source:{id:'src',type:'docker'},instance:'next'},async()=>ran++);assert.equal(ran,1);}
 // Incus never confirms: keep the lock, as before.
 {let now=0;const {store,safety}=await setup(t,{sleep:async ms=>{now+=ms;},clock:()=>now,settleTimeoutMs:10000,settleIntervalMs:5000});
  await assert.rejects(safety.run(incusArgs(()=>[{status:'Running',description:'Backing up instance'}]),async()=>{throw stop();}),e=>e.backupUncertain===true&&e.cause.localStop===true);
  assert.equal((await store.getBackupSafety()).lease.instance,'linkwarden');}
 // Any other error after dispatch keeps the lock without asking Incus.
 {const {store,safety}=await setup(t);let asked=0;
  await assert.rejects(safety.run(incusArgs(()=>{asked++;return [];}),async()=>{throw Error('source disconnected');}),e=>e.backupUncertain===true);
  assert.equal(asked,0);assert.ok((await store.getBackupSafety()).lease);}
});

test('the host load is read from Incus\'s real field name (average1min); the Go field name is still accepted', async () => {
  const { assessHost, loadAverage1Min } = await import('../lib/backupSafety.js');
  const incus = { memory: { total: 16 * 1024 ** 3, used: 4 * 1024 ** 3 }, cpu: { total: 4 }, load: { average1min: 0.69, average5min: 1.1, average10min: 1.29, processes: 1234 } };
  assert.equal(loadAverage1Min(incus), 0.69);
  assert.ok(assessHost(incus).loadPerThread > 0.17 && assessHost(incus).loadPerThread < 0.18);
  assert.equal(loadAverage1Min({ load: { Average1Min: 0.2 } }), 0.2);
  assert.throws(() => assessHost({ ...incus, load: {} }), /metrics unavailable/);
});

test('after a deliberate stop, Incus gets 15 minutes to end the export, and the reason is kept for history',async t=>{
 const stop=()=>Object.assign(Error('S3 streaming backup did not verify: Streaming archive exceeds its reviewed bound (40 GiB)'),{localStop:true,stopReason:'Streaming archive exceeds its reviewed bound (40 GiB)'});
 const args=(running)=>({source:{id:'src',type:'incus'},instance:'gitlab',client:{getInstance:async()=>({location:'lab'}),getResources:async()=>({memory:{total:64*1024**3,used:8*1024**3},cpu:{total:4},load:{average1min:0.1}}),getOperations:async()=>({running:running()})}});
 const exporting=[{status:'Running',description:'Backing up instance'}];
 // Still compressing for 14 minutes after the stream was cut: confirmed within the default wait.
 {let now=0;const {store,safety}=await setup(t,{sleep:async ms=>{now+=ms;},clock:()=>now});
  await assert.rejects(safety.run(args(()=>(now<14*60000?exporting:[])),async()=>{throw stop();}),e=>!e.backupUncertain&&e.safeReason===e.message&&/^Export stopped: Streaming archive exceeds its reviewed bound \(40 GiB\)\. Incus confirmed/.test(e.message));
  assert.equal((await store.getBackupSafety()).lease,undefined);}
 // Never ends: the lock stays, and the reason says what was stopped and how long Incus was given.
 {let now=0;const {store,safety}=await setup(t,{sleep:async ms=>{now+=ms;},clock:()=>now});
  await assert.rejects(safety.run(args(()=>exporting),async()=>{throw stop();}),e=>e.backupUncertain===true&&e.safeReason===e.message&&e.message==='Export stopped: Streaming archive exceeds its reviewed bound (40 GiB). Incus still showed an export running after 15 minutes; further exports are blocked until it is checked');
  assert.ok(now>=15*60000);assert.equal((await store.getBackupSafety()).lease.instance,'gitlab');}
 // Any other failure gives no reason that could carry remote error text.
 {const {safety}=await setup(t);
  await assert.rejects(safety.run(args(()=>[]),async()=>{throw Error('https://user:secret@s3.example/ rejected');}),e=>e.backupUncertain===true&&e.safeReason===undefined&&!e.message.includes('secret'));}
});
