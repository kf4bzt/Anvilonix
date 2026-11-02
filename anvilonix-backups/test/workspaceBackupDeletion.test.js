import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import {mkdtemp,rm,writeFile,mkdir,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workspaceBackupDeletion} from '../routes/workspaceBackupDeletion.js';
import {createBackupStore} from '../lib/backupStore.js';
import {localTarget} from '../lib/storageTargets/local.js';
async function setup(t){
  const dir=await mkdtemp(join(tmpdir(),'delete-workspace-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'storage'),storageTarget=localTarget({root}),store=createBackupStore(join(dir,'backups.json')),source={id:'lab',type:'incus',name:'Lab',apiUrl:'https://lab:8443',fingerprint:'AA'},audit=[];let role='operator',codeValid=true;
  await mkdir(join(root,'lab/web'),{recursive:true});for(const n of ['a','b'])await writeFile(join(root,`lab/web/${n}.tar.gz`),'x'.repeat(10));
  const app=express();app.use(express.json());
  app.use(workspaceBackupDeletion({getSourceStore:()=>({get:async()=>source}),getBackupStore:()=>store,getUserStore:()=>({getByUsername:async()=>({username:'alice',role})}),storageTarget,log:l=>audit.push(JSON.parse(l)),env:{SSO_APP_ID:'backups',SSO_SECRET:'s'.repeat(48),SSO_DASHBOARD_INTERNAL_URL:'http://dashboard'},fetcher:async()=>({ok:codeValid,json:async()=>({username:'alice',role:'admin',scope:'recovery-management'})})}));
  app.use((e,req,res,next)=>res.status(e.statusCode||500).json({error:e.message}));
  const body={code:'c'.repeat(43),sourceId:'lab',instance:'web',backupName:'a',expectedSource:{apiUrl:source.apiUrl,fingerprint:source.fingerprint}};
  return {store,audit,root,body,post:(a,b=body)=>request(app).post('/api/workspace-backup-deletion/'+a).send(b),exists:n=>access(join(root,`lab/web/${n}.tar.gz`)).then(()=>true,()=>false),role:v=>role=v};
}
test('deletion review checks proof, role, source and names and removes nothing',async t=>{
  const x=await setup(t);
  await x.post('preview',{...x.body,code:'bad'}).expect(401);x.role('viewer');await x.post('preview').expect(403);x.role('operator');
  await x.post('preview',{...x.body,expectedSource:{apiUrl:'https://other',fingerprint:'AA'}}).expect(409);
  for(const bad of [{backupName:'../x'},{instance:'a/b'},{sourceId:''}])await x.post('preview',{...x.body,...bad}).expect(400);
  await x.post('preview',{...x.body,backupName:'missing'}).expect(404);
  const r=await x.post('preview').expect(200);assert.equal(r.body.otherLocalCopies,1);assert.equal(r.body.lastCopy,false);assert.equal(r.body.bytes,10);assert.ok(await x.exists('a'));
});
test('apply needs the exact name and an unchanged backup, removes one local file and audits it',async t=>{
  const x=await setup(t),r=await x.post('preview').expect(200),apply={...x.body,revision:r.body.revision,requestId:'delete-request-12345'};
  await x.post('apply',{...apply,confirmName:'web/b'}).expect(400);await x.post('apply',{...apply,confirmName:'web/a',revision:'stale'}).expect(409);assert.ok(await x.exists('a'));
  await x.post('apply',{...apply,confirmName:'web/a'}).expect(200);assert.equal(await x.exists('a'),false);assert.ok(await x.exists('b'));
  assert.deepEqual(x.audit.map(a=>[a.audit,a.username,a.backupName]),[['backup-deleted','alice','a']]);await x.post('apply',{...apply,confirmName:'web/a'}).expect(404);
});
test('the last local copy needs an explicit acknowledgement',async t=>{
  const x=await setup(t);await x.post('apply',{...x.body,backupName:'b',confirmName:'web/b',revision:(await x.post('preview',{...x.body,backupName:'b'})).body.revision}).expect(200);
  const p=await x.post('preview').expect(200);assert.equal(p.body.lastCopy,true);const apply={...x.body,revision:p.body.revision,confirmName:'web/a'};
  await x.post('apply',apply).expect(400);assert.ok(await x.exists('a'));await x.post('apply',{...apply,acknowledgeLastCopy:true}).expect(200);
});
test('an active backup run or recovery blocks deletion',async t=>{
  const x=await setup(t);await x.store.recordRestore({sourceId:'lab',destinationSourceId:'lab',instance:'web',backupName:'a',restoreAs:'web2',pool:'p',username:'alice',requestId:'r'.repeat(20),digest:'d'});
  await x.post('preview').expect(409);
});
