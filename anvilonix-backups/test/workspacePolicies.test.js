import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workspacePolicies} from '../routes/workspacePolicies.js';
import {createBackupStore} from '../lib/backupStore.js';
import {encryptSecret} from '../lib/secretBox.js';
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'policy-workspace-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=createBackupStore(join(dir,'backups.json')),source={id:'lab',type:'incus',name:'Lab',apiUrl:'https://lab:8443',fingerprint:'AA'};let role='operator',codeValid=true,instances=['web','db','old'].map(name=>({name}));
  const app=express();app.use(express.json());
  app.use(workspacePolicies({getSourceStore:()=>({list:async()=>[source],getRaw:async()=>({...source,credEnc:encryptSecret({},'key')})}),getBackupStore:()=>store,getUserStore:()=>({getByUsername:async()=>({username:'alice',role})}),getAnvilonixSecret:()=>'key',incusClientFactory:()=>({listInstances:async()=>instances}),env:{SSO_APP_ID:'backups',SSO_SECRET:'s'.repeat(48),SSO_DASHBOARD_INTERNAL_URL:'http://dashboard'},fetcher:async()=>({ok:codeValid,json:async()=>({username:'alice',role:'admin',scope:'schedule-management'})})}));
  app.use((e,req,res,next)=>res.status(e.statusCode||500).json({error:e.message}));
  const body={code:'c'.repeat(43),sourceId:'lab',expectedSource:{apiUrl:source.apiUrl,fingerprint:source.fingerprint},policy:{enabled:true,portable:true,kind:'daily',hour:2,minute:0,weekday:0,keepLast:3,keepDays:0,targetId:null}};
  const post=(action,b=body)=>request(app).post('/api/workspace-policies/'+action).send(b);
  return {store,post,body,role:v=>role=v,invalid:()=>codeValid=false};
}
test('policy review requires workspace proof, a current role and an unchanged source, and changes nothing',async t=>{
  const x=await setup(t);
  await x.post('preview',{...x.body,code:'bad'}).expect(401);x.role('viewer');await x.post('preview').expect(403);x.role('operator');
  await x.post('preview',{...x.body,expectedSource:{apiUrl:'https://other:8443',fingerprint:'AA'}}).expect(409);
  const r=await x.post('preview').expect(200);assert.equal(r.body.instanceCount,3);assert.equal(r.body.impact.create.count,3);
  assert.equal(await x.store.getPolicy('lab'),null);assert.deepEqual(await x.store.listSchedules(),{});
  x.invalid();await x.post('preview').expect(401);
});
test('applying a policy creates schedules only where none exist and leaves custom schedules alone',async t=>{
  const x=await setup(t);
  await x.store.setSchedule('lab','db',{enabled:true,kind:'weekly',hour:1,minute:0,weekday:1,retention:{keepLast:9,keepDays:0},targetId:null,portable:true,origin:'instance',nextDueAt:1});
  const r=await x.post('preview').expect(200);assert.deepEqual(r.body.impact.keep.names,['db']);assert.deepEqual(r.body.impact.create.names,['old','web']);
  const apply={...x.body,revision:r.body.revision};
  await x.post('apply',{...apply,confirmName:'wrong'}).expect(400);await x.post('apply',{...apply,revision:'stale'}).expect(409);assert.equal(await x.store.getPolicy('lab'),null);
  await x.post('apply',{...apply,confirmName:'Lab'}).expect(200);
  assert.equal((await x.store.getPolicy('lab')).retention.keepLast,3);assert.equal((await x.store.getSchedule('lab','web')).origin,'policy');assert.equal((await x.store.getSchedule('lab','db')).retention.keepLast,9);
  await x.post('apply',{...apply,confirmName:'Lab'}).expect(409);
});
test('disabling a policy pauses only policy-created schedules',async t=>{
  const x=await setup(t),r=await x.post('preview').expect(200);await x.post('apply',{...x.body,revision:r.body.revision,confirmName:'Lab'}).expect(200);
  const off={...x.body,policy:{...x.body.policy,enabled:false}},p=await x.post('preview',off).expect(200);assert.equal(p.body.impact.disable.count,3);
  await x.post('apply',{...off,revision:p.body.revision,confirmName:'Lab'}).expect(200);assert.equal((await x.store.getSchedule('lab','web')).enabled,false);
});
test('policy input is validated and S3-only or paired schedules are refused',async t=>{
  const x=await setup(t),p=o=>({...x.body,policy:{...x.body.policy,...o}});
  for(const bad of [{kind:'monthly'},{enabled:'yes'},{hour:24},{keepLast:1001},{keepDays:-1},{targetId:'../x'},{targetId:'missing'}])await x.post('preview',p(bad)).expect(bad.targetId?409:400);
  for(const bad of [{destinationMode:'s3',targetId:'t'},{pairIndependentData:true},{pairedVolumes:[1]}])await x.post('preview',p(bad)).expect(409);
  const o=await x.post('options').expect(200);assert.equal(o.body.current,null);assert.equal(o.body.instanceCount,3);
});
