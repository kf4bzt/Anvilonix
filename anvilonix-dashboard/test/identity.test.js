import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {createApp} from '../app.js';
import {compareIdentity} from '../lib/identity.js';
const users=[{username:'Alice',role:'admin',passwordHash:'x'},{username:'bob',role:'operator'},{username:'carol',role:'viewer'}];
test('comparison matches usernames case-insensitively and reports role gaps and extra accounts',()=>{
  const r=compareIdentity(users.map(u=>({username:u.username,role:u.role})),{deploy:{status:'ok',users:[{username:'alice',role:'admin'},{username:'bob',role:'viewer'},{username:'zed',role:'admin'}]},backups:{status:'forbidden',message:'no'}});
  assert.deepEqual(r.rows.map(x=>x.apps.deploy.state),['match','role-differs','missing']);assert.equal(r.rows[0].apps.backups.state,'unknown');
  assert.deepEqual(r.apps.deploy.extraUsers,[{username:'zed',role:'admin'}]);assert.equal(r.apps.backups.status,'forbidden');
});
integration('identity audit needs a session, mints identity-audit codes and never returns hashes',async t=>{
  const forwarded=[];let deployDown=false;
  const control={login:async()=>({username:'alice',role:'admin'}),request:async p=>p==='/api/me'?{username:'alice',role:'admin'}:p==='/api/users'?users:[]};
  const factory=url=>url.includes('deploy')?{request:async(p,o)=>{forwarded.push({p,body:JSON.parse(o.body)});if(deployDown)throw Object.assign(new Error('x'),{status:403});return {users:[{username:'alice',role:'admin'}]};}}:url.includes('backups')?{request:async()=>{throw Object.assign(new Error('x'),{status:502});}}:control;
  const app=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{deploy:{secret:'d'.repeat(48)},backups:{secret:'b'.repeat(48)}},deployUrl:'https://deploy',backupsUrl:'https://backups'},{clientFactory:factory});
  const agent=request.agent(app);await agent.get('/api/workspace/identity').expect(401);await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  const r=await agent.get('/api/workspace/identity').expect(200);
  assert.ok(!JSON.stringify(r.body).includes('passwordHash'));assert.equal(forwarded[0].p,'/api/workspace-identity/users');assert.match(forwarded[0].body.code,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(r.body.rows[0].apps.deploy.state,'match');assert.equal(r.body.rows[1].apps.deploy.state,'missing');assert.equal(r.body.apps.backups.status,'unavailable');
  deployDown=true;assert.equal((await agent.get('/api/workspace/identity').expect(200)).body.apps.deploy.status,'forbidden');
  const bare=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{}},{clientFactory:()=>control}),a2=request.agent(bare);await a2.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  assert.equal((await a2.get('/api/workspace/identity').expect(200)).body.apps.deploy.status,'not-configured');
});

integration('provisioning copies the Control role, needs the exact username and reports each app separately',async t=>{
  const forwarded=[];let role='admin',deployFails=false;
  const control={login:async()=>({username:'alice',role}),request:async p=>p==='/api/me'?{username:'alice',role}:p==='/api/users'?users:[]};
  const factory=url=>url.includes('deploy')?{request:async(p,o)=>{forwarded.push({app:'deploy',p,body:JSON.parse(o.body)});if(deployFails)throw Object.assign(new Error('x'),{status:409,upstreamMessage:'That is the last local administrator'});return {result:'created'};}}:url.includes('backups')?{request:async(p,o)=>{forwarded.push({app:'backups',p,body:JSON.parse(o.body)});return {result:'role-updated'};}}:control;
  const app=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{deploy:{secret:'d'.repeat(48)},backups:{secret:'b'.repeat(48)}},deployUrl:'https://deploy',backupsUrl:'https://backups'},{clientFactory:factory});
  const agent=request.agent(app),url='/api/workspace/identity/provision';
  await agent.post(url).send({}).expect(401);await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  for(const bad of [{},{username:'bob',confirmName:'x',apps:['deploy']},{username:'bob',confirmName:'bob',apps:[]},{username:'bob',confirmName:'bob',apps:['control']},{username:'bob',confirmName:'bob',apps:['deploy','deploy']},{username:'x'.repeat(65),confirmName:'x'.repeat(65),apps:['deploy']}])await agent.post(url).send(bad).expect(400);
  await agent.post(url).send({username:'nobody',confirmName:'nobody',apps:['deploy']}).expect(404);assert.deepEqual(forwarded,[]);
  const r=await agent.post(url).send({username:'bob',confirmName:'bob',apps:['deploy','backups'],role:'admin'}).expect(200);
  assert.equal(r.body.role,'operator');assert.deepEqual(r.body.results,{deploy:{status:'ok',result:'created'},backups:{status:'ok',result:'role-updated'}});
  assert.deepEqual(forwarded.map(f=>[f.app,f.p,f.body.username,f.body.role]),[['deploy','/api/workspace-accounts/provision','bob','operator'],['backups','/api/workspace-accounts/provision','bob','operator']]);
  for(const f of forwarded)assert.match(f.body.code,/^[A-Za-z0-9_-]{43}$/);
  deployFails=true;const f=await agent.post(url).send({username:'bob',confirmName:'bob',apps:['deploy']}).expect(200);assert.deepEqual(f.body.results.deploy,{status:'failed',message:'That is the last local administrator'});
  role='viewer';await agent.post(url).send({username:'bob',confirmName:'bob',apps:['deploy']}).expect(403);
});

integration('account password resets and deletions need the exact username, a strong password and map app errors',async t=>{
  const forwarded=[];let mode='ok',role='admin';
  const control={login:async()=>({username:'alice',role}),request:async p=>p==='/api/me'?{username:'alice',role}:p==='/api/users'?users:[]};
  const answer=async(app,p,o)=>{forwarded.push({app,p,body:JSON.parse(o.body)});if(mode==='last')throw Object.assign(new Error('x'),{status:409,upstreamMessage:'That is the last local administrator'});if(mode==='noadmin')throw Object.assign(new Error('x'),{status:403,upstreamMessage:'A local administrator account is required'});if(mode==='down')throw new Error('network');return {result:p.endsWith('delete')?'deleted':'password-set'};};
  const factory=url=>url.includes('deploy')?{request:(p,o)=>answer('deploy',p,o)}:url.includes('backups')?{request:(p,o)=>answer('backups',p,o)}:control;
  const app=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{deploy:{secret:'d'.repeat(48)},backups:{secret:'b'.repeat(48)}},deployUrl:'https://deploy',backupsUrl:'https://backups'},{clientFactory:factory});
  const agent=request.agent(app),url='/api/workspace/identity/account',good={app:'deploy',username:'bob',action:'set-password',password:'a-long-enough-password',confirmName:'bob'};
  await agent.post(url).send(good).expect(401);await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  for(const bad of [{app:'control'},{username:''},{action:'drop'},{confirmName:'x'},{password:'short'},{password:'x'.repeat(129)},{password:'line\nbreak-password'},{password:undefined},{username:'x'.repeat(65),confirmName:'x'.repeat(65)}])await agent.post(url).send({...good,...bad}).expect(400);
  assert.deepEqual(forwarded,[]);
  const r=await agent.post(url).send(good).expect(200);assert.deepEqual(r.body,{app:'deploy',username:'bob',result:'password-set'});
  assert.deepEqual(forwarded[0],{app:'deploy',p:'/api/workspace-accounts/set-password',body:{code:forwarded[0].body.code,username:'bob',password:'a-long-enough-password'}});assert.match(forwarded[0].body.code,/^[A-Za-z0-9_-]{43}$/);
  const d=await agent.post(url).send({app:'backups',username:'bob',action:'delete',confirmName:'bob',password:'ignored-extra-field'}).expect(200);assert.equal(d.body.result,'deleted');assert.equal(forwarded[1].body.password,undefined);assert.equal(forwarded[1].p,'/api/workspace-accounts/delete');
  mode='last';assert.equal((await agent.post(url).send({...good,action:'delete'}).expect(409)).body.error,'That is the last local administrator');
  mode='noadmin';assert.match((await agent.post(url).send(good).expect(502)).body.error,/no local administrator role/);
  mode='down';assert.match((await agent.post(url).send(good).expect(502)).body.error,/did not answer/);
  role='viewer';await agent.post(url).send(good).expect(403);
});
