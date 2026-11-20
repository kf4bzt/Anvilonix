import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t){
  const dataDir=await mkdtemp(join(tmpdir(),'users-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  let role='admin',users=[{id:'u1',username:'alice',role:'admin',createdAt:'2026-01-01',passwordHash:'HASH'},{id:'u2',username:'bob',role:'viewer',createdAt:'2026-01-02',passwordHash:'HASH'}];const writes=[];
  const control={login:async()=>({username:'alice',role}),request:async(p,o={})=>{
    if(p==='/api/me')return {username:'alice',role};
    if(p==='/api/users'){if(o.method==='POST'){writes.push({m:'POST',b:JSON.parse(o.body)});return {id:'u3',username:JSON.parse(o.body).username,role:JSON.parse(o.body).role};}return users;}
    if(p.startsWith('/api/users/')){writes.push({m:o.method,p,b:o.body&&JSON.parse(o.body)});if(o.method==='DELETE')return {ok:true};return {id:'u2',username:'bob',role:'viewer'};}
    if(p==='/api/servers')return [];return [];}};
  const app=createApp({...base,dataDir},{clientFactory:()=>control}),agent=request.agent(app);await app.locals.native.ready;await agent.post('/api/auth/login').send({username:'alice',password:'x'}).expect(200);
  return {agent,writes,dataDir,role:v=>role=v};
}
const url='/api/workspace/users';
integration('user list returns no hashes and needs an administrator',async t=>{
  const x=await setup(t),r=await x.agent.get(url).expect(200);assert.deepEqual(r.body.map(u=>u.username),['alice','bob']);assert.ok(!JSON.stringify(r.body).includes('HASH'));
  x.role('viewer');await x.agent.get(url).expect(403);
});
integration('creating a user validates name, role and password length before calling Control',async t=>{
  const x=await setup(t);
  for(const bad of [{username:'a b',role:'viewer',password:'long-enough-pw1'},{username:'x'.repeat(65),role:'viewer',password:'long-enough-pw1'},{username:'ok',role:'root',password:'long-enough-pw1'},{username:'ok',role:'viewer',password:'short'},{username:'ok',role:'viewer',password:'x'.repeat(129)},{username:'ok',role:'viewer',password:'line\nbreak-password'},{username:'ok',role:'viewer'}])await x.agent.post(url).send(bad).expect(400);
  assert.equal(x.writes.length,0);
  const r=await x.agent.post(url).send({username:'carol',role:'operator',password:'correct-horse-battery'}).expect(201);
  assert.deepEqual(r.body,{id:'u3',username:'carol',role:'operator',createdAt:null,twoFactor:false});assert.deepEqual(x.writes,[{m:'POST',b:{username:'carol',password:'correct-horse-battery',role:'operator'}}]);
});
integration('role and password changes need the exact username and block self role changes',async t=>{
  const x=await setup(t);
  await x.agent.put(url+'/u2').send({role:'operator'}).expect(400);await x.agent.put(url+'/u2').send({role:'operator',confirmName:'alice'}).expect(400);
  await x.agent.put(url+'/u1').send({role:'viewer',confirmName:'alice'}).expect(400);await x.agent.put(url+'/u2').send({confirmName:'bob'}).expect(400);
  await x.agent.put(url+'/u2').send({password:'short',confirmName:'bob'}).expect(400);await x.agent.put(url+'/u9').send({role:'viewer',confirmName:'x'}).expect(404);await x.agent.put(url+'/bad%20id').send({}).expect(400);
  assert.equal(x.writes.length,0);
  await x.agent.put(url+'/u2').send({role:'operator',password:'another-long-pass1',confirmName:'bob'}).expect(200);assert.deepEqual(x.writes,[{m:'PUT',p:'/api/users/u2',b:{role:'operator',password:'another-long-pass1'}}]);
  await x.agent.put(url+'/u1').send({password:'my-new-long-password',confirmName:'alice'}).expect(200);
});
integration('deleting needs the exact username and never targets your own account',async t=>{
  const x=await setup(t);
  await x.agent.delete(url+'/u2').send({confirmName:'wrong'}).expect(400);await x.agent.delete(url+'/u1').send({confirmName:'alice'}).expect(400);await x.agent.delete(url+'/u9').send({confirmName:'x'}).expect(404);assert.equal(x.writes.length,0);
  await x.agent.delete(url+'/u2').send({confirmName:'bob'}).expect(200);assert.deepEqual(x.writes,[{m:'DELETE',p:'/api/users/u2',b:undefined}]);
});
integration('passwords are never written to Dashboard storage',async t=>{
  const x=await setup(t);await x.agent.post(url).send({username:'dave',role:'viewer',password:'never-persist-this-1'}).expect(201);
  const stored=(await Promise.all((await readdir(x.dataDir)).map(f=>readFile(join(x.dataDir,f),'latin1')))).join('');assert.ok(!stored.includes('never-persist-this-1'));
});
integration('resetting two-factor: someone else only, with the typed username',async t=>{
  const x=await setup(t);
  assert.equal((await x.agent.get(url).expect(200)).body[1].twoFactor,false);
  assert.match((await x.agent.delete(url+'/u1/2fa').send({confirmName:'alice'}).expect(400)).body.error,/your own/);
  await x.agent.delete(url+'/u2/2fa').send({confirmName:'bobby'}).expect(400);
  await x.agent.delete(url+'/u2/2fa').send({confirmName:'bob'}).expect(200);
  assert.deepEqual(x.writes.at(-1),{m:'DELETE',p:'/api/users/u2/2fa',b:undefined});
});
