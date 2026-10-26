import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workspaceTargets} from '../routes/workspaceTargets.js';
import {createBackupStore} from '../lib/backupStore.js';
import {decryptSecret} from '../lib/secretBox.js';
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'targets-workspace-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=createBackupStore(join(dir,'backups.json')),audit=[],probes=[];let role='admin',scope='destination-management',codeOk=true,fail=null;
  const app=express();app.use(express.json());
  app.use(workspaceTargets({getBackupStore:()=>store,getUserStore:()=>({getByUsername:async()=>({username:'alice',role})}),getAnvilonixSecret:()=>'k'.repeat(48),makeS3Storage:(target,secret)=>{probes.push({endpoint:target.config.endpoint,secret});return {test:async()=>{if(fail)throw Object.assign(new Error('boom'),{code:fail});},close(){}};},log:l=>audit.push(JSON.parse(l)),env:{SSO_APP_ID:'backups',SSO_SECRET:'s'.repeat(48),SSO_DASHBOARD_INTERNAL_URL:'http://dashboard'},fetcher:async()=>({ok:codeOk,json:async()=>({username:'alice',role:'admin',scope})})}));
  app.use((e,req,res,next)=>res.status(e.statusCode||500).json({error:e.message}));
  const post=(a,b={})=>request(app).post('/api/workspace-targets/'+a).send({code:'c'.repeat(43),...b});
  const good={name:'Garage',config:{endpoint:'s3.lab.test',port:3900,bucket:'backups',region:'garage',useSSL:true},secret:{accessKey:'AKIAEXAMPLE',secretKey:'SECRETEXAMPLE'}};
  return {store,audit,probes,post,good,role:v=>role=v,scope:v=>scope=v,codeBad:()=>codeOk=false,fail:v=>fail=v};
}
test('destination management needs a valid code, the right scope and a local Backups administrator',async t=>{
  const x=await setup(t);
  await x.post('list',{code:'bad'}).expect(401);x.scope('recovery-management');await x.post('list').expect(403);x.scope('destination-management');
  x.role('operator');await x.post('list').expect(403);x.role('admin');x.codeBad();await x.post('list').expect(401);
});
test('credentials are validated against the destination, stored encrypted and never returned or logged',async t=>{
  const x=await setup(t);
  for(const bad of [{...x.good,config:{...x.good.config,endpoint:'https://s3.lab.test/x'}},{...x.good,config:{...x.good.config,bucket:'A'}},{...x.good,secret:{accessKey:'only'}},{...x.good,secret:undefined},{...x.good,name:''},{...x.good,name:'x'.repeat(81)}])await x.post('save',bad).expect(400);
  assert.deepEqual(await x.store.listTargets(),[]);
  x.fail('AccessDenied');const r1=await x.post('save',x.good).expect(400);assert.match(r1.body.error,/AccessDenied/);assert.deepEqual(await x.store.listTargets(),[]);x.fail(null);
  const r=await x.post('save',x.good).expect(200);const text=JSON.stringify(r.body)+JSON.stringify(x.audit);
  assert.ok(!text.includes('SECRETEXAMPLE')&&!text.includes('AKIAEXAMPLE'));assert.equal(r.body.target.hasCredentials,true);assert.equal(r.body.target.config.bucket,'backups');
  const raw=await x.store.getRawTarget(r.body.target.id);assert.ok(!JSON.stringify(raw).includes('SECRETEXAMPLE'));assert.equal(decryptSecret(raw.secretEnc,'k'.repeat(48)).secretKey,'SECRETEXAMPLE');
  const list=await x.post('list').expect(200);assert.ok(!JSON.stringify(list.body).includes('EXAMPLE'));assert.equal(list.body.targets[0].usage.schedules,0);
  assert.deepEqual(x.audit.map(a=>a.audit),['destination-created']);
});
test('duplicates, endpoint changes without new credentials and unreachable updates are refused',async t=>{
  const x=await setup(t),id=(await x.post('save',x.good).expect(200)).body.target.id;
  await x.post('save',{...x.good,config:{...x.good.config,bucket:'other'}}).expect(409);
  await x.post('save',{...x.good,name:'garage',config:{...x.good.config,bucket:'other'}}).expect(409);
  await x.post('save',{id,name:'Garage',config:{...x.good.config,endpoint:'evil.test'}}).expect(400);
  const before=x.probes.length;x.fail('timeout');await x.post('save',{id,name:'Garage',config:{...x.good.config,bucket:'other'}}).expect(400);x.fail(null);assert.equal((await x.store.getTarget(id)).config.bucket,'backups');assert.ok(x.probes.length>before);
  await x.post('save',{id,name:'Garage 2',config:x.good.config}).expect(200);assert.equal((await x.store.getTarget(id)).name,'Garage 2');assert.equal(x.probes.at(-1).secret.secretKey,'SECRETEXAMPLE');
  const replaced=await x.post('save',{id,name:'Garage 2',config:{...x.good.config,endpoint:'new.lab.test'},secret:{accessKey:'NEWKEY',secretKey:'NEWSECRET'}}).expect(200);assert.equal(replaced.body.target.config.endpoint,'new.lab.test');
  assert.equal(decryptSecret((await x.store.getRawTarget(id)).secretEnc,'k'.repeat(48)).accessKey,'NEWKEY');
});
test('test, and delete with exact-name confirmation, refuse referenced destinations',async t=>{
  const x=await setup(t),id=(await x.post('save',x.good).expect(200)).body.target.id;
  await x.post('test',{id}).expect(200);x.fail('NoSuchBucket');await x.post('test',{id}).expect(400);x.fail(null);await x.post('test',{id:'nope'}).expect(404);
  await x.store.setSchedule('src','web',{enabled:true,targetId:id,kind:'daily',retention:{keepLast:0,keepDays:0},origin:'instance'});
  assert.equal((await x.post('list')).body.targets[0].usage.schedules,1);
  await x.post('delete',{id,confirmName:'Garage'}).expect(409);await x.store.setSchedule('src','web',{enabled:false,targetId:null,kind:'daily',retention:{keepLast:0,keepDays:0},origin:'instance'});
  await x.post('delete',{id,confirmName:'wrong'}).expect(400);await x.post('delete',{id,confirmName:'Garage'}).expect(200);assert.deepEqual(await x.store.listTargets(),[]);
  assert.deepEqual(x.audit.map(a=>a.audit),['destination-created','destination-deleted']);
});
test('SFTP destinations are listed but not manageable here',async t=>{
  const x=await setup(t),sftp=await x.store.addTarget({name:'NAS',type:'sftp',config:{host:'nas',username:'u'},secretEnc:'enc'});
  const l=(await x.post('list').expect(200)).body.targets[0];assert.equal(l.manageable,false);assert.deepEqual(l.config,{});
  await x.post('test',{id:sftp.id}).expect(409);await x.post('save',{...x.good,id:sftp.id}).expect(409);await x.post('delete',{id:sftp.id,confirmName:'NAS'}).expect(409);
});

test('only the three S3 credential keys are stored, however many extra keys the request carries',async t=>{
  const x=await setup(t),r=await x.post('save',{...x.good,secret:{...x.good.secret,sessionToken:'TOKEN',extra:'x'.repeat(5000),__proto__:{polluted:1},nested:{a:1}}}).expect(200);
  const stored=decryptSecret((await x.store.getRawTarget(r.body.target.id)).secretEnc,'k'.repeat(48));
  assert.deepEqual(Object.keys(stored).sort(),['accessKey','secretKey','sessionToken']);assert.equal({}.polluted,undefined);
  await x.post('save',{...x.good,name:'Other',config:{...x.good.config,bucket:'other'},secret:[]}).expect(400);await x.post('save',{...x.good,name:'Other',config:{...x.good.config,bucket:'other'},secret:null}).expect(400);
});
