import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t,handler,clock=Date.now){const dataDir=await mkdtemp(join(tmpdir(),'native-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));let role='admin';const calls=[];const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{if(path==='/api/me')return {username:'alice',role};calls.push({path,opts});if(handler){const r=await handler(path,opts);if(r!==undefined)return r;}if(path==='/api/servers')return [{id:'lab',name:'Lab',apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)}];if(path==='/api/alerts')return {active:[]};return [];}};const app=createApp({...base,dataDir},{clientFactory:()=>control,clock}),agent=request.agent(app);await app.locals.native.ready;await agent.post('/api/auth/login').send({username:'alice',password:'private'}).expect(200);return {agent,app,calls,dataDir,role:v=>{role=v;}};}
async function finished(agent){for(let n=0;n<100;n++){const r=await agent.get('/api/workspace/operations').expect(200);if(r.body[0]&&!['running','queued'].includes(r.body[0].status))return r.body[0];await new Promise(r=>setTimeout(r,10));}assert.fail('Operation did not finish');}

function mock({status='Stopped',uuid='u1',writes=[],renamed=true}={}){let names=['web'];return async(p,o={})=>{
  if(p==='/api/servers/lab/instances/web'&&!o.method)return {name:'web',status,config:{'volatile.uuid':uuid}};
  if(p==='/api/servers/lab/instances/web/rename'){writes.push(JSON.parse(o.body));if(renamed)names=[JSON.parse(o.body).newName];return {ok:true};}
  if(p==='/api/servers/lab/instances')return names.map(name=>({name,status:'Stopped'}));
};}
const url='/api/workspace/servers/lab/instances/web/rename',good={confirmName:'web',newName:'web-pre-restore-20261022',expectedUuid:'u1',requestId:'rename-request-12345'};
integration('rename needs the exact name, a valid new name and the reviewed UUID before anything is queued',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  for(const bad of [{confirmName:'x'},{newName:'web'},{newName:'1bad'},{newName:'has space'},{expectedUuid:''},{requestId:'short'}])await agent.post(url).send({...good,...bad}).expect(400);
  assert.equal(writes.length,0);
});
integration('rename runs once, keeps the instance stopped and confirms both names',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  await agent.post(url).send(good).expect(202);const j=await finished(agent);assert.equal(j.status,'succeeded');assert.match(j.message,/nothing was deleted/);
  await agent.post(url).send(good).expect(202);assert.equal(writes.length,1);assert.deepEqual(writes[0],{newName:'web-pre-restore-20261022',expectedUuid:'u1'});
});
integration('rename refuses a running instance, a replaced instance and an unconfirmed result',async t=>{
  for(const [m,label] of [[{status:'Running'},'running'],[{uuid:'replacement'},'replaced'],[{renamed:false},'unconfirmed']]){
    const writes=[],{agent}=await setup(t,mock({writes,...m}));await agent.post(url).send(good).expect(202);const j=await finished(agent);
    assert.notEqual(j.status,'succeeded',label);assert.equal(writes.length,label==='unconfirmed'?1:0,label);
  }
});
integration('a failed job shows the service\'s own error, and stays cautious when there was no answer',async t=>{
  const run=async err=>{const base=mock();const {agent}=await setup(t,async(p,o={})=>{if(p.endsWith('/rename'))throw err;return base(p,o);});await agent.post(url).send(good).expect(202);return finished(agent);};
  const said=await run(Object.assign(new Error('Upstream HTTP 502'),{status:502,upstreamMessage:'Instance is busy running a "backup" operation.'}));
  assert.equal(said.status,'needs-attention');assert.equal(said.message,'The operation failed: Instance is busy running a "backup" operation. Inspect the target before retrying.');
  const silent=await run(new Error('socket hang up'));
  assert.equal(silent.status,'needs-attention');assert.match(silent.message,/could not be confirmed/);assert.doesNotMatch(silent.message,/socket/);
});
integration('Restore in place asks Control to release the MAC; a plain rename does not',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  await agent.post(url).send({...good,releaseMac:true}).expect(202);await finished(agent);
  assert.deepEqual(writes[0],{newName:'web-pre-restore-20261022',expectedUuid:'u1',releaseMac:true});
});
