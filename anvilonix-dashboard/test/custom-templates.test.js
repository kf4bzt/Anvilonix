import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t,handler,clock=Date.now){const dataDir=await mkdtemp(join(tmpdir(),'native-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));let role='admin';const calls=[];const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{if(path==='/api/me')return {username:'alice',role};calls.push({path,opts});if(handler){const r=await handler(path,opts);if(r!==undefined)return r;}if(path==='/api/servers')return [{id:'lab',name:'Lab',apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)}];if(path==='/api/alerts')return {active:[]};return [];}};const app=createApp({...base,dataDir},{clientFactory:()=>control,clock}),agent=request.agent(app);await app.locals.native.ready;await agent.post('/api/auth/login').send({username:'alice',password:'private'}).expect(200);return {agent,app,calls,dataDir,role:v=>{role=v;}};}
async function finished(agent){for(let n=0;n<100;n++){const r=await agent.get('/api/workspace/operations').expect(200);if(r.body[0]&&!['running','queued'].includes(r.body[0].status))return r.body[0];await new Promise(r=>setTimeout(r,10));}assert.fail('Operation did not finish');}

const custom={schemaVersion:1,id:'my-web',name:'My web',description:'Custom web',category:'Web',difficulty:'beginner',spec:{image:'ubuntu/noble/cloud',cloudInit:{'user-data':'#cloud-config\npackages: [nginx]'}},ports:[{host:8081,container:80}]};
const url='/api/workspace/templates';
async function importIt(agent,t=custom,n='a'){const r=await agent.post(url+'/preview').send(t).expect(200);await agent.post(url).send({reviewId:r.body.reviewId,confirmName:t.id}).expect(201);return r;}
integration('custom templates need a session-bound review and exact id, then appear next to built-ins',async t=>{
  const {agent,app}=await setup(t),r=await agent.post(url+'/preview').send(custom).expect(200);
  assert.match(r.body.template.spec.cloudInit['user-data'],/nginx/);
  await agent.post(url).send({reviewId:r.body.reviewId,confirmName:'wrong'}).expect(400);
  const stranger=request.agent(app);await stranger.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);await stranger.post(url).send({reviewId:r.body.reviewId,confirmName:'my-web'}).expect(409);
  await agent.post(url).send({reviewId:r.body.reviewId,confirmName:'my-web'}).expect(201);await agent.post(url).send({reviewId:r.body.reviewId,confirmName:'my-web'}).expect(409);
  const list=(await agent.get(url).expect(200)).body,mine=list.find(x=>x.id==='my-web');
  assert.equal(mine.origin,'custom');assert.equal(mine.cpu,1);assert.deepEqual(mine.inputs,[]);assert.ok(list.some(x=>x.origin==='built-in'));
  assert.equal((await agent.get(url).expect(200)).body.filter(x=>x.origin==='custom').length,1);
});
integration('template import rejects unknown fields, bad shapes, duplicate and built-in ids',async t=>{
  const {agent}=await setup(t),builtin=(await agent.get(url).expect(200)).body.find(x=>x.origin==='built-in').id;
  for(const bad of [{...custom,extra:1},{...custom,id:'Bad Id'},{...custom,spec:{image:'x y'}},{...custom,difficulty:'wizard'},[],{}])await agent.post(url+'/preview').send(bad).expect(400);
  await agent.post(url+'/preview').send({...custom,id:builtin}).expect(409);
  await importIt(agent);await agent.post(url+'/preview').send(custom).expect(409);
});
integration('large cloud-init is accepted only on the template review route',async t=>{
  const {agent}=await setup(t),big={...custom,spec:{...custom.spec,cloudInit:{'user-data':'#cloud-config\n#'+'x'.repeat(100000)}}};
  await agent.post(url+'/preview').send(big).expect(200);
  await agent.post('/api/workspace/connections').send({name:'x'.repeat(20000)}).expect(413);
});
integration('custom templates deploy, export a portable copy and can be removed with confirmation',async t=>{
  const {agent}=await setup(t);await importIt(agent);
  const d=await agent.post('/api/workspace/deploy/preview').send({serverId:'lab',templateId:'my-web',instanceName:'web1',overrides:{},parameters:{}}).expect(200);
  assert.match(d.body.spec.cloudInitUserData,/nginx/);
  const exp=await agent.get(url+'/my-web/export').expect(200);assert.match(exp.headers['content-disposition'],/my-web\.json/);assert.deepEqual(exp.body,custom);
  await agent.delete(url+'/my-web').send({confirmName:'x'}).expect(400);
  const builtin=(await agent.get(url).expect(200)).body.find(x=>x.origin==='built-in').id;await agent.delete(url+'/'+builtin).send({confirmName:builtin}).expect(409);
  await agent.delete(url+'/Bad_Id').send({}).expect(400);
  await agent.delete(url+'/my-web').send({confirmName:'my-web'}).expect(200);await agent.delete(url+'/my-web').send({confirmName:'my-web'}).expect(404);
  await agent.post('/api/workspace/deploy/preview').send({serverId:'lab',templateId:'my-web',instanceName:'web1'}).expect(404);
  await importIt(agent,exp.body);
});
integration('an anonymous caller never gets the larger template body limit',async t=>{
  const {app}=await setup(t),big={...custom,spec:{...custom.spec,cloudInit:{'user-data':'#cloud-config\n#'+'x'.repeat(100000)}}};
  await request(app).post(url+'/preview').send(big).expect(413);
});
