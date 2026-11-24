import test from 'node:test';import assert from 'node:assert/strict';import express from 'express';import request from 'supertest';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {workspaceBackups} from '../routes/workspaceBackups.js';import {createBackupStore} from '../lib/backupStore.js';import {encryptSecret} from '../lib/secretBox.js';import {publicBackupRun} from '../lib/protectionView.js';

async function fixture(t,{status='needs-review',startedAt='2000-01-01T00:00:00Z'}={}){
 const dir=await mkdtemp(join(tmpdir(),'cancel-run-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=createBackupStore(join(dir,'backups.json'));let role='operator',operations={},blocked=true;
 const source={id:'src',type:'incus',apiUrl:'https://lab:8443',fingerprint:'AA'},app=express();app.use(express.json());
 app.use(workspaceBackups({backupSafety:{status:async()=>({blocked})},getSourceStore:()=>({get:async()=>source,getRaw:async()=>({credEnc:encryptSecret({},'key')})}),getBackupStore:()=>store,getUserStore:()=>({getByUsername:async()=>({username:'alice',role})}),getAnvilonixSecret:()=>'key',incusClientFactory:()=>({getOperations:async()=>operations}),env:{SSO_APP_ID:'backups',SSO_SECRET:'s',SSO_DASHBOARD_URL:'http://dashboard'},fetcher:async()=>({ok:true,json:async()=>({role:'admin',scope:'backup-management',username:'alice'})})}));
 const run=await store.recordRun({sourceId:'src',instance:'web',startedAt,status,name:'',bytes:0,safetyReason:status==='needs-review'?'Export outcome needs inspection; further exports are blocked':undefined});
 const body={code:'x'.repeat(43),sourceId:'src',instance:'web',runId:run.id,expectedSource:{apiUrl:source.apiUrl,fingerprint:source.fingerprint}};
 const inspect=(b=body)=>request(app).post('/api/workspace-backups/inspect-cancel').send(b);
 const cancel=(revision,extra={})=>request(app).post('/api/workspace-backups/cancel-run').send({...body,revision,requestId:'cancel-run-request-0001',confirmName:'web',note:'Incus shows nothing running; the export never finished.',...extra});
 return {app,store,run,body,inspect,cancel,role:v=>role=v,ops:v=>operations=v,blocked:v=>blocked=v};
}

test('a needs-review run is cancelled with its reason, and the lock its export left is released',async t=>{
 const x=await fixture(t);await x.store.claimBackupExport({id:'stuck-lease',sourceId:'src',instance:'web',startedAt:'2000-01-01T00:00:05Z',observation:{host:'node1'}});
 const p=(await x.inspect().expect(200)).body;
 assert.deepEqual([p.recordedStatus,p.interrupted,p.lock.state,p.lock.host],['needs-review',false,'this-instance','node1']);
 const r=(await x.cancel(p.revision).expect(200)).body;assert.deepEqual([r.status,r.lockReleased],['cancelled',true]);
 const [row]=await x.store.listRuns();
 assert.equal(row.status,'cancelled');assert.ok(row.finishedAt);assert.deepEqual([row.cancellation.username,row.cancellation.previousStatus,row.cancellation.lockReleased],['alice','needs-review',true]);
 const safety=await x.store.getBackupSafety();assert.equal(safety.lease,undefined);assert.equal(safety.releases[0].leaseId,'stuck-lease');assert.match(safety.releases[0].note,/^Cancelled run /);
 await x.store.claimBackupExport({id:'next-export'});assert.equal((await x.store.getBackupSafety()).lease.id,'next-export','the queue is open again');
 await x.cancel(p.revision).expect(200);await x.cancel(p.revision,{note:'A different reason for the same request.'}).expect(409);
 assert.deepEqual(publicBackupRun(row).cancellation,{at:row.cancellation.at,username:'alice',lockReleased:true});assert.equal(publicBackupRun(row).status,'cancelled');
});

test('a run left running by an earlier engine is cancelled; a lock for another instance is left alone',async t=>{
 const x=await fixture(t,{status:'running'});await x.store.claimBackupExport({id:'other-lease',sourceId:'src',instance:'db',startedAt:'2000-01-01T00:00:00Z'});
 const p=(await x.inspect().expect(200)).body;assert.deepEqual([p.interrupted,p.lock.state,p.lock.instance],[true,'other-instance','db']);
 assert.equal((await x.cancel(p.revision).expect(200)).body.lockReleased,false);
 assert.equal((await x.store.listRuns())[0].cancellation.previousStatus,'running');assert.equal((await x.store.getBackupSafety()).lease.id,'other-lease');
});

test('runs still in progress or finished, live Incus operations, a live export and viewers are refused',async t=>{
 const live=await fixture(t,{status:'running',startedAt:new Date(Date.now()+60000).toISOString()});assert.match((await live.inspect().expect(409)).body.error,/still in progress/);
 const done=await fixture(t,{status:'success'});assert.match((await done.inspect().expect(409)).body.error,/already finished/);
 const x=await fixture(t);
 x.ops({running:[{status:'Running',description:'Backing up instance',resources:{instances:['/1.0/instances/web']}}]});assert.match((await x.inspect().expect(409)).body.error,/Incus still shows/);x.ops({});
 await x.store.claimBackupExport({id:'live-lease',sourceId:'src',instance:'web'});x.blocked(false);assert.match((await x.inspect().expect(409)).body.error,/running in the engine now/);x.blocked(true);
 x.role('viewer');await x.inspect().expect(403);x.role('operator');
 const p=(await x.inspect().expect(200)).body;
 await x.cancel(p.revision,{confirmName:'wrong'}).expect(400);await x.cancel(p.revision,{note:'short'}).expect(400);
 assert.equal((await x.store.listRuns())[0].status,'needs-review');assert.equal((await x.store.getBackupSafety()).lease.id,'live-lease');
});

test('a lock or run that changed after inspection must be inspected again',async t=>{
 const x=await fixture(t),p=(await x.inspect().expect(200)).body;
 await x.store.claimBackupExport({id:'new-lease',sourceId:'src',instance:'web'});await x.cancel(p.revision).expect(409);
 const q=(await x.inspect().expect(200)).body;await x.store.updateRun(x.run.id,{bytes:42});await x.cancel(q.revision).expect(409);
 assert.equal((await x.store.listRuns())[0].status,'needs-review');assert.equal((await x.store.getBackupSafety()).lease.id,'new-lease');
});
