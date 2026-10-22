import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
async function setup(t,loginRole='viewer'){
  const dataDir=await mkdtemp(join(tmpdir(),'ro-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  let role=loginRole;const controlCalls=[],integrationCalls=[];
  const control={login:async u=>({username:u,role}),request:async(p,o={})=>{
    if(p==='/api/me')return {username:'sam',role};controlCalls.push(`${o.method||'GET'} ${p}`);
    if(p==='/api/servers')return [{id:'a',name:'Lab',apiUrl:'https://a:8443',fingerprint:'AA'}];
    if(p==='/api/servers/a/instances')return [{name:'web',status:'Running',type:'container'}];
    if(p==='/api/alerts')return {active:[]};return [];}};
  const integration=async p=>{integrationCalls.push(p);return [];};
  const factory=url=>url.includes('deploy')||url.includes('monitor')||url.includes('backups')?{request:integration,login:async()=>({})}:control;
  const app=createApp({sessionSecret:'r'.repeat(48),controlUrl:'https://control.test',dataDir,deployUrl:'https://deploy.test',deployUsername:'u',deployPassword:'p',monitoringUrl:'https://monitor.test',monitorUsername:'u',monitorPassword:'p',backupsUrl:'https://backups.test',backupsToken:'t',apps:{deploy:{name:'Deploy',publicUrl:'https://d',secret:'d'.repeat(48)}}},{clientFactory:factory});
  await app.locals.native.ready;const agent=request.agent(app);
  return {agent,app,controlCalls,integrationCalls,setRole:v=>{role=v;},login:u=>agent.post('/api/auth/login').send({username:u||'sam',password:'pw'})};
}
integration('viewer and operator may sign in; unknown roles may not',async t=>{
  for(const r of ['viewer','operator']){const x=await setup(t,r);const l=await x.login().expect(200);assert.equal(l.body.role,r);}
  const g=await setup(t,'guest');await g.login().expect(403);
});
integration('read-only roles see only Control-session data, never integration data or app links',async t=>{
  const x=await setup(t,'viewer');await x.login().expect(200);x.integrationCalls.length=0;
  const r=await x.agent.get('/api/dashboard').expect(200);
  assert.equal(r.body.readOnly,true);assert.equal(r.body.role,'viewer');assert.equal(r.body.capabilities.native,false);assert.deepEqual(r.body.apps,[]);assert.deepEqual(r.body.operations,[]);
  assert.equal(r.body.fleet.data[0].name,'Lab');for(const k of ['deployments','monitoring','backups'])assert.equal(r.body[k].status,'unconfigured');assert.equal(r.body.kubernetesProtection,undefined);
  assert.deepEqual(x.integrationCalls,[]);assert.equal((await x.agent.get('/api/auth/me').expect(200)).body.role,'viewer');
});
integration('every management route stays administrator-only for read-only roles',async t=>{
  const x=await setup(t,'operator');await x.login().expect(200);x.controlCalls.length=0;
  const gets=['/api/workspace/connections','/api/workspace/templates','/api/workspace/operations','/api/workspace/users','/api/workspace/alert-config','/api/workspace/identity','/api/workspace/servers/a/storage-pools/options','/api/workspace/protection/connection-consistency','/api/workspace/protection/host-collectors','/api/workspace/protection/recovery-points/s/web','/api/workspace/servers/a/instances/web','/api/workspace/gateway/state'];
  for(const p of gets)await x.agent.get(p).expect(403);
  const posts=[['/api/workspace/deploy',{}],['/api/workspace/connections',{}],['/api/workspace/users',{username:'x',role:'admin',password:'long-enough-pw12'}],['/api/workspace/servers/a/instances/web/action',{action:'stop'}],['/api/workspace/servers/a/storage-pools/preview',{}],['/api/workspace/templates/preview',{}],['/api/workspace/protection/backups/preview',{}],['/api/workspace/protection/policies/apply',{}]];
  for(const [p,b] of posts)await x.agent.post(p).send(b).expect(403);
  await x.agent.put('/api/workspace/alert-config').send({}).expect(403);await x.agent.delete('/api/workspace/users/u1').send({}).expect(403);
  await x.agent.get('/sso/authorize?app=deploy&state='+'a'.repeat(43)).expect(403);
  assert.deepEqual(x.controlCalls.filter(c=>!c.startsWith('GET ')),[]);
});
integration('an administrator demoted mid-session loses management routes and cached admin data at once',async t=>{
  const x=await setup(t,'admin');await x.login().expect(200);
  const a=await x.agent.get('/api/dashboard').expect(200);assert.equal(a.body.readOnly,undefined);assert.equal(a.body.capabilities.native,true);await x.agent.get('/api/workspace/connections').expect(200);
  x.setRole('viewer');
  await x.agent.get('/api/workspace/connections').expect(403);const v=await x.agent.get('/api/dashboard').expect(200);assert.equal(v.body.readOnly,true);assert.equal(v.body.capabilities.native,false);assert.equal(v.body.deployments.status,'unconfigured');
  x.setRole('guest');await x.agent.get('/api/dashboard').expect(403);
});
