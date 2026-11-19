import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';

const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t,{clustered=false,ceph,cert}={}){
 const dataDir=await mkdtemp(join(tmpdir(),'ports-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 let role='admin';const calls=[];
 const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{
  if(path==='/api/me')return {username:'alice',role};calls.push(`${opts.method||'GET'} ${path}`);
  if(path==='/api/servers')return [{id:'lab',name:'Lab',apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)}];
  if(path==='/api/alert-config')return {config:{rules:{},digest:{enabled:true,intervalHours:24},webhook:{url:'https://hooks.test/x'}},digestState:{lastSentAt:'2026-11-17T00:00:00Z'}};
  if(path==='/api/alert-config/digest/send-now')return {ok:true};
  if(path==='/api/servers/lab/ceph/health')return ceph;
  if(path==='/api/servers/lab/resources')return {profiles:[],networks:[],pools:[]};
  if(path==='/api/servers/lab/cluster')return {enabled:clustered,members:clustered?[{name:'a',status:'Online'}]:[]};
  if(path==='/api/servers/lab/cluster/enable')return {ok:true,updated:{fingerprint:'b'.repeat(64)},fingerprintError:null};
  if(path==='/api/servers/lab/connection-diagnostics')return {schemaVersion:1,startedAt:'2026-11-17T00:00:00Z',completedAt:'2026-11-17T00:00:02Z',stages:[{id:'incus-api',label:'Dashboard → Incus API',status:'passed',summary:'ok',durationMs:12,secret:'PRIVATE'},{id:'guest',label:'Guest execution',status:'failed',summary:'probe failed',code:'guest_execution_failed',nextAction:'Try serial'},{id:'x',label:'odd',status:'exploded',summary:''}],body:opts.body};
  if(path==='/api/client-certificate')return cert;
  if(path==='/api/alerts')return {active:[]};return [];
 }};
 const app=createApp({...base,dataDir},{clientFactory:()=>control}),agent=request.agent(app);await app.locals.native.ready;
 await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
 return {agent,calls,role:v=>{role=v;}};
}
async function settled(agent){for(let n=0;n<100;n++){const [j]=(await agent.get('/api/workspace/operations').expect(200)).body;if(j&&!['queued','running'].includes(j.status))return j;await new Promise(r=>setTimeout(r,10));}throw new Error('operation did not finish');}

integration('send digest now forwards to Control and returns the refreshed configuration',async t=>{
 const x=await setup(t);
 const r=await x.agent.post('/api/workspace/alert-config/digest/send-now').send({}).expect(200);
 assert.equal(r.body.digest.enabled,true);assert.ok(x.calls.includes('POST /api/alert-config/digest/send-now'));
 x.role('viewer');await x.agent.post('/api/workspace/alert-config/digest/send-now').send({}).expect(403);
});

integration('Ceph health is projected, bounded and reports unconfigured or unreachable endpoints',async t=>{
 const ok=await setup(t,{ceph:{configured:true,reachable:true,overallStatus:'HEALTH_WARN',checks:[{code:'OSD_DOWN',severity:'HEALTH_WARN',message:'1 osds down',secret:'PRIVATE'}],osds:{up:2,in:3,total:3},pgs:{total:64,activeClean:0},pools:[{name:'rbd',pgNum:64,usedBytes:1024,totalBytes:2048}],cephApiKey:'PRIVATE'}});
 const r=(await ok.agent.get('/api/workspace/servers/lab/ceph/health').expect(200)).body;
 assert.equal(r.overallStatus,'HEALTH_WARN');assert.equal(r.checks[0].code,'OSD_DOWN');assert.ok(!JSON.stringify(r).includes('PRIVATE'));
 const off=await setup(t,{ceph:{configured:false}});assert.deepEqual((await off.agent.get('/api/workspace/servers/lab/ceph/health').expect(200)).body,{configured:false});
 const down=await setup(t,{ceph:{configured:true,reachable:false,error:'timeout'}});assert.equal((await down.agent.get('/api/workspace/servers/lab/ceph/health').expect(200)).body.reachable,false);
});

integration('enabling clustering is reviewed, confirmed by member name and reports the re-pinned fingerprint',async t=>{
 const x=await setup(t);
 await x.agent.post('/api/workspace/servers/lab/cluster/enable/preview').send({serverName:'bad name'}).expect(400);
 await x.agent.post('/api/workspace/servers/lab/cluster/enable/preview').send({serverName:'lab01',httpsAddress:'https://x:8443'}).expect(400);
 const review=(await x.agent.post('/api/workspace/servers/lab/cluster/enable/preview').send({serverName:'lab01',httpsAddress:'10.0.0.5:8443'}).expect(200)).body;
 assert.equal(review.newApiUrl,'https://10.0.0.5:8443');assert.ok(review.warnings.some(w=>w.includes('certificate')));
 assert.ok(!x.calls.some(c=>c.includes('/cluster/enable')));
 await x.agent.post('/api/workspace/servers/lab/cluster/enable').send({reviewId:review.reviewId,confirmName:'lab02',requestId:'cluster-request-0001'}).expect(400);
 await x.agent.post('/api/workspace/servers/lab/cluster/enable').send({reviewId:review.reviewId,confirmName:'lab01',requestId:'cluster-request-0001'}).expect(202);
 const job=await settled(x.agent);assert.equal(job.status,'succeeded',job.message);assert.match(job.message,/re-pinned fingerprint b{64}; verify it independently/);
 assert.ok(x.calls.includes('POST /api/servers/lab/cluster/enable'));
});

integration('an already clustered connection cannot be reviewed for enabling',async t=>{
 const x=await setup(t,{clustered:true});
 await x.agent.post('/api/workspace/servers/lab/cluster/enable/preview').send({serverName:'lab01'}).expect(409);
});

integration('Connection Doctor forwards an optional instance and bounds the staged report',async t=>{
 const x=await setup(t);
 await x.agent.post('/api/workspace/servers/lab/connection-doctor').send({instanceName:'../x'}).expect(400);
 const r=(await x.agent.post('/api/workspace/servers/lab/connection-doctor').send({instanceName:'web'}).expect(200)).body;
 assert.deepEqual(r.stages.map(s=>s.status),['passed','failed','warning']);assert.equal(r.stages[1].nextAction,'Try serial');assert.ok(!JSON.stringify(r).includes('PRIVATE'));
 assert.ok(x.calls.includes('POST /api/servers/lab/connection-diagnostics'));
 x.role('viewer');await x.agent.post('/api/workspace/servers/lab/connection-doctor').send({}).expect(403);
});

const PEM='-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
integration('the first-run trust step reads Control\'s client certificate, administrators only',async t=>{
 const x=await setup(t,{cert:{pem:PEM,fingerprint:'c'.repeat(64),subject:'CN=anvilonix-control',validTo:'2036-11-17T00:00:00.000Z',key:'PRIVATE'}});
 const r=(await x.agent.get('/api/workspace/client-certificate').expect(200)).body;
 assert.deepEqual(r,{pem:PEM,fingerprint:'c'.repeat(64),subject:'CN=anvilonix-control',validTo:'2036-11-17T00:00:00.000Z'});
 x.role('viewer');await x.agent.get('/api/workspace/client-certificate').expect(403);
 const bad=await setup(t,{cert:{pem:'-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----',fingerprint:'c'.repeat(64)}});
 await bad.agent.get('/api/workspace/client-certificate').expect(502);
});
