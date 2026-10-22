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

const net={name:'br1',type:'bridge',managed:true,status:'Created',description:'Lab',used_by:[],config:{'ipv4.address':'10.9.0.1/24','ipv4.nat':'true','bridge.mtu':'1500'}};
function mock({clustered=false,raw=net,writes=[]}={}){return async(p,o)=>{
  if(p.endsWith('/resources'))return {profiles:[],networks:[],pools:[]};
  if(p.endsWith('/cluster'))return {enabled:clustered,members:clustered?[{name:'n1'}]:[]};
  if(p.endsWith('/networks/br1')){if(o.method){writes.push({method:o.method,body:o.body&&JSON.parse(o.body)});return {ok:true};}return raw;}
};}
const url='/api/workspace/servers/lab/networks';
integration('bridge edit sends only reviewed changes with the description and once',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  await agent.post(url+'/preview').send({action:'edit',name:'br1'}).expect(400);
  const r=await agent.post(url+'/preview').send({action:'edit',name:'br1',nat:false,description:'Lab',mtu:'1400',ipv4:'10.0.0.1/8'}).expect(200);
  assert.deepEqual(r.body.spec.changes.map(c=>c.field),['nat','mtu']);
  const body={reviewId:r.body.reviewId,confirmName:'br1',requestId:'net-edit-1234567890'};
  await agent.post(url).send({...body,confirmName:'x'}).expect(400);await agent.post(url).send(body).expect(202);assert.equal((await finished(agent)).status,'succeeded');await agent.post(url).send(body).expect(202);
  assert.equal(writes.length,1);assert.deepEqual(writes[0],{method:'PUT',body:{type:'bridge',description:'Lab',values:{'ipv4.nat':false,'bridge.mtu':1400}}});
});
integration('bridge edit rejects unmanaged networks, bad values, NAT without IPv4 and clusters',async t=>{
  const writes=[],ok=await setup(t,mock({writes}));
  for(const bad of [{nat:'maybe'},{mtu:'100'},{mtu:'99999'},{description:'x'.repeat(256)}])await ok.agent.post(url+'/preview').send({action:'edit',name:'br1',...bad}).expect(400);
  const u=await setup(t,mock({raw:{...net,managed:false},writes}));await u.agent.post(url+'/preview').send({action:'edit',name:'br1',nat:false}).expect(400);
  const n=await setup(t,mock({raw:{...net,config:{'ipv4.address':'none'}},writes}));await n.agent.post(url+'/preview').send({action:'edit',name:'br1',nat:true}).expect(400);
  const c=await setup(t,mock({clustered:true,writes}));await c.agent.post(url+'/preview').send({action:'edit',name:'br1',nat:false}).expect(409);
  assert.equal(writes.length,0);
});
integration('bridge deletion refuses referenced networks and a network that changed after review',async t=>{
  const writes=[];let raw=net;const {agent}=await setup(t,async(p,o)=>mock({raw,writes})(p,o));
  raw={...net,used_by:['/1.0/instances/web']};await agent.post(url+'/preview').send({action:'delete',name:'br1'}).expect(409);
  raw=net;const r=await agent.post(url+'/preview').send({action:'delete',name:'br1'}).expect(200);
  raw={...net,used_by:['/1.0/profiles/default']};await agent.post(url).send({reviewId:r.body.reviewId,confirmName:'br1',requestId:'net-del-12345678901'}).expect(202);
  assert.equal((await finished(agent)).status,'needs-attention');assert.equal(writes.length,0);
  raw=net;const r2=await agent.post(url+'/preview').send({action:'delete',name:'br1'}).expect(200);
  await agent.post(url).send({reviewId:r2.body.reviewId,confirmName:'br1',requestId:'net-del-98765432101'}).expect(202);assert.equal((await finished(agent)).status,'succeeded');assert.equal(writes[0].method,'DELETE');
});
