import test from 'node:test';import assert from 'node:assert/strict';
import {parseSchedule} from '../lib/backupSchedule.js';
import {backupCoverage} from '../lib/backupCoverage.js';
import {reviewPairedBackup,performPairedBackup} from '../lib/pairedBackup.js';
import {pairedFixture} from './helpers/pairedFixture.js';
const review=x=>reviewPairedBackup({...x,instance:'web',reviewCoverage:backupCoverage});
test('pairing is explicit and requires S3 and an integer data ceiling',()=>{
 assert.equal(parseSchedule({}).pairIndependentData,undefined);
 const body={destinationMode:'s3',targetId:'s3',pairIndependentData:true,dataArchiveLimitGiB:16};assert.equal(parseSchedule(body).dataArchiveLimitGiB,16);
 for(const patch of [{destinationMode:'local'},{dataArchiveLimitGiB:null},{dataArchiveLimitGiB:313},{dataArchiveLimitGiB:'16'},{pairIndependentData:'true'}])assert.throws(()=>parseSchedule({...body,...patch}));
});
test('review covers system separately and binds volume identity/path without changing dependency flags',async()=>{
 const x=pairedFixture(),before=structuredClone(x.guest),p=await review(x);assert.equal(p.system.scope,'system');assert.equal(p.volumes.length,1);assert.equal(p.bindings[0].volume,'data');assert.equal(p.bindings[0].path,'/data');assert.deepEqual(x.guest,before);assert.equal(p.volumes[0].plan.archiveLimitGiB,16);
});
test('replacement of volume, guest, member, path or source invalidates saved pairing',async()=>{
 for(const change of [x=>x.volume.created_at='2026-02-01',x=>x.guest.config['volatile.uuid']='new',x=>x.guest.location='other',x=>x.guest.expanded_devices.data.path='/other',x=>x.source.fingerprint='BB']){
  const x=pairedFixture(),p=await review(x);x.schedule.pairedIdentity=p.identity;change(x);await assert.rejects(review(x));
 }
});
test('missing identity, duplicate attachment, no disks and host mounts fail closed',async()=>{
 for(const change of [x=>delete x.volume.created_at,x=>x.guest.expanded_devices.duplicate={...x.guest.expanded_devices.data,path:'/more'},x=>delete x.guest.expanded_devices.data,x=>x.guest.expanded_devices.host={type:'disk',path:'/host',source:'/private'}]){const x=pairedFixture();change(x);await assert.rejects(review(x));}
});
test('pair completes serially and retains each distinct archive identity',async()=>{
 const p=await review(pairedFixture()),order=[],saved=[];
 const result=await performPairedBackup({plan:p,verify:async()=>order.push('verify'),persist:async c=>saved.push(structuredClone(c)),runSystem:async()=>{order.push('system');return {archiveId:'root',name:'root',bytes:5};},runVolume:async()=>{order.push('volume');return {archiveId:'data',name:'data',bytes:7};}});
 assert.deepEqual(order,['verify','system','verify','volume']);assert.deepEqual(result.pairedComponents.map(c=>c.archiveId),['root','data']);assert.ok(saved.at(-1).every(c=>c.status==='success'));
});
test('later component failure retains completed archive and never reports complete pair',async()=>{
 const p=await review(pairedFixture());p.bindings.push({...p.bindings[0],volume:'later'});let latest,calls=0;
 await assert.rejects(performPairedBackup({plan:p,verify:async()=>{},persist:async c=>latest=structuredClone(c),runSystem:async()=>({archiveId:'kept',name:'root',bytes:5}),runVolume:async()=>{calls++;throw Object.assign(Error('uncertain'),{backupUncertain:true});}}),e=>e.backupUncertain===true);
 assert.equal(calls,1);assert.equal(latest[0].archiveId,'kept');assert.equal(latest[0].status,'success');assert.equal(latest[1].status,'needs-review');assert.equal(latest[2].status,'not-started');
});
test('pre-dispatch identity failure starts no component and persists failure',async()=>{
 const p=await review(pairedFixture());let latest,starts=0;
 await assert.rejects(performPairedBackup({plan:p,verify:async()=>{throw Error('changed');},persist:async c=>latest=structuredClone(c),runSystem:async()=>starts++,runVolume:async()=>starts++}));assert.equal(starts,0);assert.equal(latest[0].status,'failed');assert.equal(latest[1].status,'not-started');
});
test('public paired outcomes retain archive IDs and omit credential-bearing internal fields',async()=>{
 const {publicBackupRun}=await import('../lib/protectionView.js');const r=publicBackupRun({status:'running',startedAt:'2026-01-01',pairedComponents:[{kind:'system',status:'success',archiveId:'root',secret:'hidden'},{kind:'custom-volume',status:'running',volume:'data',secret:'hidden'}]},{engineStartedAt:Date.parse('2026-02-01')});
 assert.equal(r.status,'needs-review');assert.equal(r.pairedComponents[1].status,'needs-review');assert.equal(r.pairedComponents[0].archiveId,'root');assert.ok(!JSON.stringify(r).includes('hidden'));
});
