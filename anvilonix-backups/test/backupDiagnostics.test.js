import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {appendDiagnostic,publicDiagnostics,createRunDiagnostics} from '../lib/backupDiagnostics.js';
import {createBackupStore} from '../lib/backupStore.js';
import {publicBackupRun} from '../lib/protectionView.js';
const healthy=()=>({memory:{total:16*1024**3,used:4*1024**3},cpu:{total:4},load:{average1min:0.2}});
async function setup(t){const dir=await mkdtemp(join(tmpdir(),'backup-diagnostics-'));t.after(()=>rm(dir,{recursive:true,force:true}));const store=createBackupStore(join(dir,'backups.json')),run=await store.recordRun({sourceId:'s',instance:'app',status:'running'});return {store,run};}
test('bounded diagnostics retain first samples, latest samples and whole-run peaks without raw errors',()=>{
 let d;for(let i=0;i<200;i++)d=appendDiagnostic(d,{kind:'sample',at:new Date(i*1000).toISOString(),host:'node3',state:i===20?'pressure':'ok',headroomBytes:i===20?1:1000,loadPerThread:i===20?4:0.2,rawError:'secret-url'});
 const p=publicDiagnostics({...d,credential:'secret'});assert.equal(p.samples.length,120);assert.equal(p.sampleCount,200);assert.equal(p.pressureCount,1);assert.equal(p.minHeadroomBytes,1);assert.equal(p.maxLoadPerThread,4);assert.equal(p.truncated,true);assert.equal(p.samples[9].at,new Date(9000).toISOString());assert.equal(p.samples.at(-1).at,new Date(199000).toISOString());assert.equal(JSON.stringify(p).includes('secret'),false);
});
test('sampler records pressure, unreachable/moved gaps; stop removes timers and does not leak errors',async t=>{
 const {store,run}=await setup(t);let callback,cleared=false,mode='ok';
 const d=createRunDiagnostics({store,runId:run.id,setTimer:fn=>{callback=fn;return 1;},clearTimer:()=>cleared=true});
 const client={getInstance:async()=>({location:mode==='moved'?'node4':'node3'}),getResources:async()=>{if(mode==='unavailable')throw Error('credential://secret');const r=healthy();if(mode==='pressure')r.load.average1min=8;return r;}};
 await d.phase('export');const sample=await d.start({source:{type:'incus'},client,instance:'app',host:'node3'});
 for(const next of ['pressure','unavailable','moved']){mode=next;await sample();}
 await d.stop();callback();await sample();
 const p=publicDiagnostics(await store.getBackupDiagnostics(run.id));assert.equal(cleared,true);assert.equal(p.sampleCount,4);assert.equal(p.pressureCount,1);assert.equal(p.unavailableCount,2);assert.equal(JSON.stringify(p).includes('secret'),false);
});
test('store phase updates and concurrent samples preserve evidence and final outcome; summaries omit samples',async t=>{
 const {store,run}=await setup(t);
 await store.appendBackupDiagnostic(run.id,{kind:'phase',phase:'queued'});
 await Promise.all([store.appendBackupDiagnostic(run.id,{kind:'sample',host:'node3',state:'unavailable'}),store.updateRun(run.id,{status:'success',finishedAt:new Date().toISOString()})]);
 const r=(await store.listRuns())[0],p=publicBackupRun(r);assert.equal(r.status,'success');assert.equal((await store.getBackupDiagnostics(run.id)).events.at(-1).phase,'success');assert.equal(p.diagnostics.unavailableCount,1);assert.equal(p.diagnostics.samples,undefined);
});
test('diagnostic persistence failure cannot fail backup instrumentation',async()=>{
 const d=createRunDiagnostics({store:{appendBackupDiagnostic:async()=>{throw Error('disk full');}},runId:'r'});await d.phase('export');await d.stop();
});
test('host collector readings are persisted as allowlisted evidence and can flag diagnostic pressure',async t=>{
 const {store,run}=await setup(t),d=createRunDiagnostics({store,runId:run.id,collectHost:async()=>({collectorState:'connected',metrics:{cpuPercent:98,ioWaitPercent:1,memoryAvailableBytes:1234,ioPressure:12,disks:[{name:'sda',awaitMs:50,busyPercent:90,inFlight:2,token:'secret'}]},before:{}}),setTimer:()=>1,clearTimer:()=>{}});
 await d.start({source:{type:'incus',id:'s'},host:'node3',instance:'app',client:{getInstance:async()=>({location:'node3'}),getResources:async()=>healthy()}});await d.stop();
 const p=publicDiagnostics(await store.getBackupDiagnostics(run.id));assert.equal(p.samples[0].collectorState,'connected');assert.equal(p.samples[0].cpuPercent,98);assert.equal(p.samples[0].disks[0].awaitMs,50);assert.equal(p.pressureCount,1);assert.equal(JSON.stringify(p).includes('secret'),false);
});

test("S3 transfer phases remain visible instead of staying on export",()=>{let d;for(const phase of ["export","s3-upload","s3-verify","s3-stored","success"]){d=appendDiagnostic(d,{kind:"phase",phase});assert.equal(d.phase,phase);}assert.deepEqual(d.events.map(e=>e.phase),["export","s3-upload","s3-verify","s3-stored","success"]);});
