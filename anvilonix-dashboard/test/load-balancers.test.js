import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
import {lbListView,lbStatusView,lbSpecInput} from '../lib/loadBalancers.js';

const REV_A='a'.repeat(64),REV_B='b'.repeat(64);
const frontend={name:'web',mode:'http',listenPort:80,balance:'roundrobin',healthCheck:{type:'http',path:'/',intervalSeconds:5},backends:[{address:'10.0.0.11',port:8080,weight:100}]};

test('views bound the inventory, status and health and drop unknown fields',()=>{
 const [v]=lbListView([{name:'web-lb',network:'incusbr0',frontends:[{...frontend,secret:'PRIVATE'}],revision:REV_A,instanceUuid:'u1',instanceStatus:'Running',secret:'PRIVATE'}]);
 assert.ok(!JSON.stringify(v).includes('PRIVATE'));assert.equal(v.frontends[0].backends[0].port,8080);
 assert.equal(lbListView([{name:'old',legacy:true,frontends:'junk'}])[0].frontends.length,0);
 assert.throws(()=>lbListView({}),{statusCode:502});
 const s=lbStatusView({state:'weird',health:[{frontend:'web',backends:[{address:'10.0.0.11',port:8080,status:'EXPLODED'}]}],liveRevision:'nope'});
 assert.equal(s.state,'unknown');assert.equal(s.health[0].backends[0].status,'unknown');assert.equal(s.liveRevision,null);
});

test('spec input forwards only spec fields',()=>{
 assert.deepEqual(lbSpecInput({name:'web-lb',network:'incusbr0',frontends:[frontend],evil:1},{create:true}),{name:'web-lb',network:'incusbr0',frontends:[frontend]});
 assert.deepEqual(lbSpecInput({name:'x',frontends:[frontend]},{create:false}),{frontends:[frontend]});
 assert.throws(()=>lbSpecInput({name:'1bad',network:'n',frontends:[]},{create:true}),{statusCode:400});
});

const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{},loadBalancerPollMs:1};
async function setup(t,{provisionPolls=0,state='ready'}={}){
 const dataDir=await mkdtemp(join(tmpdir(),'lb-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 let role='admin',polls=0;const calls=[],lbs=new Map();
 const revisionFor=spec=>JSON.stringify(spec.frontends).includes('10.0.0.12')?REV_B:REV_A;
 const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{
  if(path==='/api/me')return {username:'alice',role};calls.push(`${opts.method||'GET'} ${path}`);
  if(path==='/api/servers')return [{id:'lab',name:'Lab',apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)}];
  const body=opts.body?JSON.parse(opts.body):null;
  if(path==='/api/servers/lab/loadbalancers'&&!opts.method)return [...lbs.values()];
  if(path==='/api/servers/lab/loadbalancers/render'){if(!body.frontends.length)throw Object.assign(new Error('Upstream HTTP 400'),{status:400,upstreamMessage:'Add 1–20 frontends'});const revision=revisionFor(body);return {revision,config:`# anvilonix-revision ${revision}\nfrontend fe_web`};}
  if(path==='/api/servers/lab/loadbalancers'&&opts.method==='POST'){lbs.set(body.name,{name:body.name,network:body.network,frontends:body.frontends,revision:revisionFor(body),instanceUuid:'uuid-'+body.name,instanceStatus:'Running'});return lbs.get(body.name);}
  const m=path.match(/^\/api\/servers\/lab\/loadbalancers\/([^/]+)(\/status)?$/);
  if(m){const lb=lbs.get(m[1]);if(!lb)throw Object.assign(new Error('Upstream HTTP 404'),{status:404});
   if(m[2]){polls++;return {name:lb.name,state:polls<=provisionPolls?'provisioning':state,liveRevision:polls<=provisionPolls?null:lb.revision,expectedRevision:lb.revision,health:[{frontend:'web',backends:[{address:'10.0.0.11',port:8080,status:'DOWN'}]}]};}
   if(opts.method==='PUT'){if(body.expectedRevision!==lb.revision)throw Object.assign(new Error('Upstream HTTP 409'),{status:409,upstreamMessage:'changed'});lb.frontends=body.frontends;lb.revision=revisionFor(body);return lb;}
   if(opts.method==='DELETE'){if(body.expectedUuid!==lb.instanceUuid)throw Object.assign(new Error('Upstream HTTP 409'),{status:409,upstreamMessage:'identity'});lbs.delete(lb.name);return {ok:true};}
   return {...lb,config:`# anvilonix-revision ${lb.revision}`};}
  if(path==='/api/alerts')return {active:[]};return [];
 }};
 const app=createApp({...base,dataDir},{clientFactory:()=>control}),agent=request.agent(app);await app.locals.native.ready;
 await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
 return {agent,app,calls,lbs,role:v=>{role=v;}};
}
async function settled(agent){for(let n=0;n<200;n++){const [j]=(await agent.get('/api/workspace/operations').expect(200)).body;if(j&&!['queued','running'].includes(j.status))return j;await new Promise(r=>setTimeout(r,5));}assert.fail('operation did not finish');}
const url='/api/workspace/servers/lab/loadbalancers';
const create={action:'create',spec:{name:'web-lb',network:'incusbr0',frontends:[frontend]}};

integration('creating a load balancer reviews the rendered file and follows provisioning until the revision is live',async t=>{
 const x=await setup(t,{provisionPolls:2});
 const review=(await x.agent.post(url+'/preview').send(create).expect(200)).body;
 assert.equal(review.after.revision,REV_A);assert.equal(review.before,null);assert.ok(review.warnings.some(w=>w.includes('port forward')));
 assert.ok(!x.calls.some(c=>c==='POST /api/servers/lab/loadbalancers'));
 await x.agent.post(url).send({reviewId:review.reviewId,confirmName:'wrong',requestId:'lb-request-000000001'}).expect(400);
 await x.agent.post(url).send({reviewId:review.reviewId,confirmName:'web-lb',requestId:'lb-request-000000001'}).expect(202);
 const job=await settled(x.agent);assert.equal(job.status,'succeeded',job.message);assert.match(job.message,/serving revision aaaaaaaaaaaa\. 1 backend\(s\) report DOWN/);
 assert.equal(x.calls.filter(c=>c.endsWith('/web-lb/status')).length,3);
 await x.agent.post(url+'/preview').send(create).expect(409);
});

integration('an update shows before and after, binds to the read revision and waits for the reload',async t=>{
 const x=await setup(t);
 x.lbs.set('web-lb',{name:'web-lb',network:'incusbr0',frontends:[frontend],revision:REV_A,instanceUuid:'uuid-web-lb',instanceStatus:'Running'});
 await x.agent.post(url+'/preview').send({action:'update',name:'web-lb',spec:{frontends:[frontend]}}).expect(409);
 const next={...frontend,backends:[...frontend.backends,{address:'10.0.0.12',port:8080}]};
 const review=(await x.agent.post(url+'/preview').send({action:'update',name:'web-lb',spec:{frontends:[next]}}).expect(200)).body;
 assert.equal(review.before.revision,REV_A);assert.equal(review.after.revision,REV_B);
 await x.agent.post(url).send({reviewId:review.reviewId,confirmName:'web-lb',requestId:'lb-request-000000002'}).expect(202);
 const job=await settled(x.agent);assert.equal(job.status,'succeeded',job.message);assert.equal(x.lbs.get('web-lb').revision,REV_B);
});

integration('a render rejection is shown at review and nothing is created',async t=>{
 const x=await setup(t);
 const res=await x.agent.post(url+'/preview').send({action:'create',spec:{name:'web-lb',network:'incusbr0',frontends:[]}}).expect(400);
 assert.match(res.body.error,/frontends/);assert.equal(x.lbs.size,0);
});

integration('a failed provisioning is reported and not retried',async t=>{
 const x=await setup(t,{state:'failed'});
 const review=(await x.agent.post(url+'/preview').send(create).expect(200)).body;
 await x.agent.post(url).send({reviewId:review.reviewId,confirmName:'web-lb',requestId:'lb-request-000000003'}).expect(202);
 const job=await settled(x.agent);assert.equal(job.status,'needs-attention');assert.match(job.message,/cloud-init/);
 assert.equal(x.calls.filter(c=>c==='POST /api/servers/lab/loadbalancers').length,1);
});

integration('deletion is UUID-bound, verified, and administrator-only',async t=>{
 const x=await setup(t);
 x.lbs.set('web-lb',{name:'web-lb',network:'incusbr0',frontends:[frontend],revision:REV_A,instanceUuid:'uuid-web-lb',instanceStatus:'Running'});
 const review=(await x.agent.post(url+'/preview').send({action:'delete',name:'web-lb'}).expect(200)).body;
 assert.equal(review.after,null);assert.ok(review.warnings.some(w=>w.includes('Port forwards')));
 await x.agent.post(url).send({reviewId:review.reviewId,confirmName:'web-lb',requestId:'lb-request-000000004'}).expect(202);
 assert.equal((await settled(x.agent)).status,'succeeded');assert.equal(x.lbs.size,0);
 assert.ok(x.calls.includes('DELETE /api/servers/lab/loadbalancers/web-lb'));
 await x.agent.post(url+'/preview').send({action:'delete',name:'../x'}).expect(400);
 x.role('viewer');await x.agent.get(url).expect(403);
});
