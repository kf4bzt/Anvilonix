import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {workspaceAccounts} from '../routes/workspaceAccounts.js';
import {createUserStore} from '../lib/userStore.js';
async function setup(t,{scope='account-management',ok=true}={}){
  const dir=await mkdtemp(join(tmpdir(),'accounts-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const store=createUserStore(join(dir,'users.json')),audit=[];
  await store.add({username:'alice',passwordHash:'h',role:'admin'});await store.add({username:'bob',passwordHash:'h',role:'viewer'});
  const app=express();app.use(express.json());
  app.use(workspaceAccounts({getUserStore:()=>store,log:l=>audit.push(JSON.parse(l)),env:{SSO_APP_ID:'backups',SSO_SECRET:'s'.repeat(48),SSO_DASHBOARD_INTERNAL_URL:'http://dashboard'},fetcher:async()=>({ok,json:async()=>({username:'alice',role:'admin',scope})})}));
  return {store,audit,dir,post:(b,action='provision')=>request(app).post('/api/workspace-accounts/'+action).send({code:'c'.repeat(43),...b})};
}
test('provisioning needs a valid code, the account scope and a local administrator',async t=>{
  await (await setup(t)).post({code:'bad',username:'carol',role:'viewer'}).expect(401);
  await (await setup(t,{ok:false})).post({username:'carol',role:'viewer'}).expect(401);
  await (await setup(t,{scope:'identity-audit'})).post({username:'carol',role:'viewer'}).expect(403);
  const x=await setup(t);await x.store.update((await x.store.getByUsername('alice')).id,{role:'operator'});await x.post({username:'carol',role:'viewer'}).expect(403);
});
test('a missing account is created single-sign-on only, with the given role and an audit line',async t=>{
  const x=await setup(t);
  for(const bad of [{username:'a b',role:'viewer'},{username:'x'.repeat(65),role:'viewer'},{username:'carol',role:'root'},{username:'carol'},{role:'viewer'}])await x.post(bad).expect(400);
  const r=await x.post({username:'carol',role:'operator'}).expect(200);assert.deepEqual(r.body,{username:'carol',role:'operator',result:'created'});
  const u=await x.store.getByUsername('carol');assert.equal(u.role,'operator');assert.match(u.passwordHash,/^\$2[aby]\$/);
  assert.ok(!(await readFile(join(x.dir,'users.json'),'utf8')).includes('"password"'));assert.deepEqual(x.audit,[{audit:'account-created',actor:'alice',username:'carol',role:'operator'}]);
  assert.equal((await x.post({username:'carol',role:'operator'}).expect(200)).body.result,'unchanged');
});
test('role alignment never changes your own role or demotes the last administrator',async t=>{
  const x=await setup(t);
  assert.equal((await x.post({username:'bob',role:'operator'}).expect(200)).body.result,'role-updated');assert.equal((await x.store.getByUsername('bob')).role,'operator');
  await x.post({username:'alice',role:'viewer'}).expect(409);
  await x.store.add({username:'dan',passwordHash:'h',role:'admin'});assert.equal((await x.post({username:'dan',role:'viewer'}).expect(200)).body.result,'role-updated');
  assert.deepEqual(x.audit.map(a=>a.audit),['account-role-changed','account-role-changed']);
});

test('password reset sets a new hash for an existing account only, with strong-password checks and an audit line',async t=>{
  const x=await setup(t),before=(await x.store.getByUsername('bob')).passwordHash;
  for(const pw of ['short','x'.repeat(129),'line\nbreak-password',undefined])await x.post({username:'bob',password:pw},'set-password').expect(400);
  await x.post({username:'nobody',password:'a-long-enough-password'},'set-password').expect(404);assert.equal((await x.store.getByUsername('bob')).passwordHash,before);
  const r=await x.post({username:'bob',password:'a-long-enough-password'},'set-password').expect(200);assert.deepEqual(r.body,{username:'bob',result:'password-set'});
  const after=(await x.store.getByUsername('bob')).passwordHash;assert.notEqual(after,before);assert.match(after,/^\$2[aby]\$/);
  assert.ok(!JSON.stringify(x.audit).includes('a-long-enough-password'));assert.deepEqual(x.audit,[{audit:'account-password-reset',actor:'alice',username:'bob'}]);
});
test('deletion removes one account, never your own or the last administrator, and unknown actions are 404',async t=>{
  const x=await setup(t);
  await x.post({username:'alice'},'delete').expect(409);await x.post({username:'nobody'},'delete').expect(404);await x.post({username:'a b'},'delete').expect(400);await x.post({},'nope').expect(404);
  const r=await x.post({username:'bob'},'delete').expect(200);assert.deepEqual(r.body,{username:'bob',result:'deleted'});assert.equal(await x.store.getByUsername('bob'),undefined);assert.ok(await x.store.getByUsername('alice'));
  assert.deepEqual(x.audit,[{audit:'account-deleted',actor:'alice',username:'bob',role:'viewer'}]);
  await x.store.add({username:'dan',passwordHash:'h',role:'admin'});await x.post({username:'dan'},'delete').expect(200);
});
