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

const prof={name:'dev',description:'Dev',used_by:['/1.0/instances/web'],config:{'limits.cpu':'2','limits.memory':'2GiB','cloud-init.user-data':'#cloud-config\nsecret','volatile.x':'1','user.note':'hi','security.nesting':'true'},
  devices:{root:{type:'disk',path:'/',pool:'local'},eth0:{type:'nic',network:'br1',name:'eth0',mtu:'1400'},web:{type:'proxy',listen:'tcp:0.0.0.0:80',connect:'tcp:127.0.0.1:80'},tty:{type:'unix-char',path:'/dev/ttyS0',mode:'0660'}}};
function mock({raw=prof,writes=[]}={}){return async(p,o)=>{if(p.endsWith('/profiles/dev')){if(o.method){writes.push({method:o.method,body:JSON.parse(o.body)});return {ok:true};}return raw;}};}
const url='/api/workspace/servers/lab/profile-settings/dev';
const intent=(over={})=>({description:'Dev',config:{'user.note':'hi','security.nesting':'true'},devices:{eth0:prof.devices.eth0,web:prof.devices.web},...over});
integration('profile editor shows only editable devices and config, never secrets or the root disk',async t=>{
  const {agent}=await setup(t,mock()),r=await agent.get(url).expect(200),text=JSON.stringify(r.body);
  assert.deepEqual(Object.keys(r.body.devices),['eth0','web']);assert.deepEqual(Object.keys(r.body.config),['security.nesting','user.note']);
  assert.ok(!text.includes('secret')&&!text.includes('volatile')&&!text.includes('ttyS0'));assert.equal(r.body.usedByCount,1);
});
integration('profile edit applies reviewed changes once and preserves every untouched value',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  const edit=intent({devices:{eth0:{...prof.devices.eth0,network:'br2'},extra:{type:'nic',network:'br1'}},config:{'user.note':'changed'}});
  const r=await agent.post(url+'/preview').send(edit).expect(200);
  assert.deepEqual(r.body.spec.changes.devices,{added:['extra'],removed:['web'],changed:['eth0']});assert.deepEqual(r.body.spec.changes.config,{added:[],removed:['security.nesting'],changed:['user.note']});
  const body={reviewId:r.body.reviewId,confirmName:'dev',requestId:'profile-set-12345678'};
  await agent.put(url).send({...body,confirmName:'x'}).expect(400);await agent.put(url).send({...body,config:{evil:'1'}}).expect(202);assert.equal((await finished(agent)).status,'succeeded');await agent.put(url).send(body).expect(202);
  assert.equal(writes.length,1);const w=writes[0].body,devs=Object.fromEntries(w.devices.map(d=>[d.name,{type:d.type,...d.values}]));
  assert.deepEqual(w.config,{'user.note':'changed'});assert.equal(w.cpu,'2');assert.equal(w.memory,'2GiB');assert.equal(w.cloudInitUserData,'#cloud-config\nsecret');assert.equal(w.description,'Dev');
  assert.deepEqual(devs.root,prof.devices.root);assert.deepEqual(devs.tty,prof.devices.tty);assert.equal(devs.eth0.network,'br2');assert.equal(devs.eth0.mtu,'1400');assert.ok(devs.extra&&!devs.web);
});
integration('profile edit rejects protected, malformed and unchanged input before any write',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  const bad=[{devices:{...intent().devices,r2:{type:'disk',path:'/',pool:'p'}}},{devices:{root:{type:'disk',pool:'p',path:'/data'}}},{devices:{tty:{type:'nic',network:'x'}}},{devices:{x:{type:'usb'}}},{devices:{x:{type:'proxy',listen:'tcp:1'}}},{devices:{x:{type:'nic'}}},{devices:{'a b':{type:'nic',network:'x'}}},
    {config:{'limits.cpu':'4'}},{config:{'volatile.x':'1'}},{config:{'cloud-init.user-data':'x'}},{config:{'User.Bad':'1'}},{config:{a:1}},{config:[]},{},intent()];
  for(const b of bad)await agent.post(url+'/preview').send(Object.keys(b).length&&!('description' in b)&&b!==undefined&&('devices' in b||'config' in b)?{...intent(),...b}:b).expect(400);
  assert.equal(writes.length,0);
});
integration('profile edit fails when the profile or its references change after review',async t=>{
  const writes=[];let raw=prof;const {agent}=await setup(t,async(p,o)=>mock({raw,writes})(p,o));
  const r=await agent.post(url+'/preview').send(intent({config:{}})).expect(200);
  raw={...prof,used_by:[...prof.used_by,'/1.0/instances/db']};await agent.put(url).send({reviewId:r.body.reviewId,confirmName:'dev',requestId:'profile-set-98765432'}).expect(202);
  assert.equal((await finished(agent)).status,'needs-attention');assert.equal(writes.length,0);
});
