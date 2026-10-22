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

const pool={name:'fast',driver:'zfs',status:'Created',description:'Fast tier',config:{size:'30GiB',source:'/var/lib/incus/disks/fast.img'}};
function mock({clustered=false,raw=pool,writes=[]}={}){return async(p,o)=>{
  if(p.endsWith('/resources'))return {profiles:[],networks:[],pools:[{name:'local'},{name:'fast'}]};
  if(p.endsWith('/cluster'))return {enabled:clustered,members:clustered?[{name:'n1'}]:[]};
  if(p.endsWith('/storage-pools/fast')&&!o.method)return raw;
  if(p.includes('/storage-pools')&&['POST','PUT','DELETE'].includes(o.method)){writes.push({method:o.method,path:p,body:o.body&&JSON.parse(o.body)});return {ok:true};}
};}
const url='/api/workspace/servers/lab/storage-pools';
integration('pool creation needs a session-bound review and sends only reviewed settings once',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  const r=await agent.post(url+'/preview').send({action:'create',name:'bulk',driver:'btrfs',size:'40GiB',source:'/dev/sda'}).expect(200);
  assert.equal(r.body.spec.source,undefined);
  const body={reviewId:r.body.reviewId,confirmName:'bulk',requestId:'pool-create-12345678'};
  await agent.post(url).send({...body,confirmName:'wrong'}).expect(400);
  await agent.post(url).send({...body,size:'1PiB'}).expect(202);assert.equal((await finished(agent)).status,'succeeded');
  await agent.post(url).send(body).expect(202);
  assert.equal(writes.length,1);assert.deepEqual(writes[0].body,{driver:'btrfs',name:'bulk',description:'',values:{size:'40GiB'}});
});
integration('pool creation rejects duplicates, bad sizes, dir sizes and clustered servers before any write',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  for(const bad of [{name:'fast',driver:'dir'},{name:'x',driver:'zfs',size:'500MiB'},{name:'x',driver:'dir',size:'10GiB'},{name:'x',driver:'zfs',size:'big'},{name:'../x',driver:'dir'},{name:'x',driver:'ceph'}])await agent.post(url+'/preview').send({action:'create',...bad}).expect(bad.name==='fast'?409:400);
  const c=await setup(t,mock({clustered:true,writes}));await c.agent.post(url+'/preview').send({action:'create',name:'x',driver:'dir'}).expect(409);
  assert.equal(writes.length,0);
});
integration('pool growth is grow-only, preserves the description and rejects a changed pool',async t=>{
  const writes=[];let raw=pool;const {agent}=await setup(t,async(p,o)=>mock({raw,writes})(p,o));
  for(const size of ['30GiB','10GiB','lots'])await agent.post(url+'/preview').send({action:'grow',name:'fast',size}).expect(400);
  const r=await agent.post(url+'/preview').send({action:'grow',name:'fast',size:'60GiB'}).expect(200);assert.equal(r.body.spec.currentSize,'30GiB');
  const body={reviewId:r.body.reviewId,confirmName:'fast',requestId:'pool-grow-123456789'};
  raw={...pool,config:{...pool.config,size:'40GiB'}};await agent.post(url).send(body).expect(202);assert.equal((await finished(agent)).status,'needs-attention');assert.equal(writes.length,0);
  raw=pool;const r2=await agent.post(url+'/preview').send({action:'grow',name:'fast',size:'60GiB'}).expect(200);
  await agent.post(url).send({...body,reviewId:r2.body.reviewId,requestId:'pool-grow-987654321'}).expect(202);assert.equal((await finished(agent)).status,'succeeded');
  assert.deepEqual(writes[0].body,{driver:'zfs',description:'Fast tier',values:{size:'60GiB'}});
});
integration('device-backed and directory pools cannot be grown here',async t=>{
  const {agent}=await setup(t,async(p,o)=>mock({raw:{...pool,config:{size:'30GiB',source:'/dev/sdb'}}})(p,o));
  await agent.post(url+'/preview').send({action:'grow',name:'fast',size:'60GiB'}).expect(400);
});

integration('pool deletion needs acknowledgement, empty references and an unchanged pool',async t=>{
  const writes=[];let raw={...pool,used_by:[]};const {agent}=await setup(t,async(p,o)=>mock({raw,writes})(p,o));
  raw={...pool,used_by:['/1.0/instances/web']};await agent.post(url+'/preview').send({action:'delete',name:'fast'}).expect(409);
  raw={...pool,status:'Pending',used_by:[]};await agent.post(url+'/preview').send({action:'delete',name:'fast'}).expect(409);
  raw={...pool};await agent.post(url+'/preview').send({action:'delete',name:'fast'}).expect(503);
  raw={...pool,used_by:[]};const r=await agent.post(url+'/preview').send({action:'delete',name:'fast'}).expect(200);assert.equal(r.body.spec.driver,'zfs');
  const body={reviewId:r.body.reviewId,confirmName:'fast',requestId:'pool-del-123456789'};
  await agent.post(url).send(body).expect(400);await agent.post(url).send({...body,acknowledge:true,confirmName:'x'}).expect(400);
  raw={...pool,used_by:['/1.0/images/abc']};await agent.post(url).send({...body,acknowledge:true}).expect(202);assert.equal((await finished(agent)).status,'needs-attention');assert.equal(writes.length,0);
  raw={...pool,used_by:[]};const r2=await agent.post(url+'/preview').send({action:'delete',name:'fast'}).expect(200);
  await agent.post(url).send({...body,reviewId:r2.body.reviewId,acknowledge:true,requestId:'pool-del-987654321'}).expect(202);assert.equal((await finished(agent)).status,'succeeded');
  assert.equal(writes.length,1);assert.equal(writes[0].method,'DELETE');assert.ok(writes[0].path.endsWith('/storage-pools/fast'));
});
