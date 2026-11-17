import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
import {ruleFromInput,forwardsView,forwardPreview} from '../lib/networkForwards.js';

const add={listenAddress:'192.168.1.50',protocol:'tcp',listenPort:'8080',targetAddress:'10.0.0.5',targetPort:'80'};
const forward=(ports,extra={})=>({listenAddress:'192.168.1.50',description:'',defaultTarget:'',location:null,ports,...extra});
const rule=(listenPort,protocol='tcp')=>({protocol,listenPort,targetAddress:'10.0.0.5',targetPort:'80',description:''});

test('rules validate addresses, family, ports, member and description',()=>{
 assert.deepEqual(ruleFromInput(add,{action:'add'}),{...add,target:null,description:''});
 assert.deepEqual(ruleFromInput({listenAddress:'192.168.1.50',protocol:'udp',listenPort:'53'},{action:'remove'}),{listenAddress:'192.168.1.50',protocol:'udp',listenPort:'53',target:null});
 for(const bad of [{listenAddress:'host'},{protocol:'icmp'},{listenPort:'0'},{listenPort:'80-90'},{targetAddress:'fd00::5'},{targetPort:'70000'},{target:'../x'},{description:'a\nb'}])
  assert.throws(()=>ruleFromInput({...add,...bad},{action:'add'}),{statusCode:400},JSON.stringify(bad));
});

test('the forward view is bounded and drops unknown fields',()=>{
 const v=forwardsView([{listenAddress:'192.168.1.50',ports:[{...rule('8080'),secret:'PRIVATE'}],secret:'PRIVATE'}]);
 assert.ok(!JSON.stringify(v).includes('PRIVATE'));assert.equal(v[0].location,null);
 assert.throws(()=>forwardsView({}),{statusCode:502});
 assert.throws(()=>forwardsView(Array(201).fill({})),{statusCode:502});
});

test('previews describe create, append, remove and delete, and refuse conflicts',()=>{
 const instances=[{name:'web',ipv4:'10.0.0.5, 10.0.0.6'}];
 const create=forwardPreview({action:'add',rule:ruleFromInput(add,{action:'add'}),forwards:[],instances});
 assert.equal(create.effect,'create');assert.equal(create.targetInstance,'web');assert.equal(create.confirm,'192.168.1.50 tcp/8080');assert.equal(create.state,'null');
 assert.ok(create.warnings.some(w=>w.includes('creates a forward')));
 assert.equal(forwardPreview({action:'add',rule:ruleFromInput(add,{action:'add'}),forwards:[forward([rule('443')])]}).effect,'append');
 assert.throws(()=>forwardPreview({action:'add',rule:ruleFromInput(add,{action:'add'}),forwards:[forward([rule('8080')])]}),{statusCode:409});
 const removeRule=ruleFromInput(add,{action:'remove'});
 assert.equal(forwardPreview({action:'remove',rule:removeRule,forwards:[forward([rule('8080'),rule('443')])]}).effect,'remove-rule');
 const last=forwardPreview({action:'remove',rule:removeRule,forwards:[forward([rule('8080')])]});assert.equal(last.effect,'delete-forward');assert.ok(last.warnings.some(w=>w.includes('whole forward')));
 assert.throws(()=>forwardPreview({action:'remove',rule:removeRule,forwards:[]}),{statusCode:409});
 assert.ok(forwardPreview({action:'add',rule:ruleFromInput(add,{action:'add'}),forwards:[],instances:[]}).warnings.some(w=>w.includes('No instance')));
 // A member-specific forward is a different forward from the unscoped one.
 assert.equal(forwardPreview({action:'add',rule:ruleFromInput({...add,target:'lab02'},{action:'add'}),forwards:[forward([rule('8080')])],clusterEnabled:true,members:[{name:'lab02'}]}).effect,'create');
 assert.throws(()=>forwardPreview({action:'add',rule:ruleFromInput({...add,target:'gone'},{action:'add'}),forwards:[],clusterEnabled:true,members:[{name:'lab02'}]}),{statusCode:409});
});

const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t){
 const dataDir=await mkdtemp(join(tmpdir(),'forwards-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
 let role='admin';const calls=[],state={forwards:[]};
 const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{
  if(path==='/api/me')return {username:'alice',role};calls.push(`${opts.method||'GET'} ${path}`);
  if(path==='/api/servers')return [{id:'lab',name:'Lab',apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)}];
  if(path==='/api/servers/lab/resources')return {profiles:[],networks:[],pools:[]};
  if(path==='/api/servers/lab/cluster')return {enabled:false};
  if(path==='/api/servers/lab/instances')return [{name:'web',ipv4:'10.0.0.5'}];
  if(path==='/api/servers/lab/networks/br0/forwards'&&!opts.method)return state.forwards;
  if(path==='/api/servers/lab/networks/br0/forwards'&&opts.method==='POST'){const b=JSON.parse(opts.body);const f=state.forwards.find(f=>f.listenAddress===b.listenAddress);const p={protocol:b.protocol,listenPort:String(b.listenPort),targetAddress:b.targetAddress,targetPort:String(b.targetPort),description:b.description};if(f)f.ports.push(p);else state.forwards.push({listenAddress:b.listenAddress,description:'',defaultTarget:'',location:null,ports:[p]});return {ok:true};}
  const m=path.match(/^\/api\/servers\/lab\/networks\/br0\/forwards\/([^/]+)\/(tcp|udp)\/(\d+)$/);
  if(m&&opts.method==='DELETE'){const f=state.forwards.find(f=>f.listenAddress===decodeURIComponent(m[1]));f.ports=f.ports.filter(p=>!(p.protocol===m[2]&&p.listenPort===m[3]));if(!f.ports.length)state.forwards=state.forwards.filter(x=>x!==f);return {ok:true};}
  if(path==='/api/alerts')return {active:[]};return [];
 }};
 const app=createApp({...base,dataDir},{clientFactory:()=>control}),agent=request.agent(app);await app.locals.native.ready;
 await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
 return {agent,app,calls,state,role:v=>{role=v;}};
}
async function settled(agent){for(let n=0;n<100;n++){const [j]=(await agent.get('/api/workspace/operations').expect(200)).body;if(j&&!['queued','running'].includes(j.status))return j;await new Promise(r=>setTimeout(r,10));}assert.fail('operation did not finish');}
const url='/api/workspace/servers/lab/networks/br0/forwards';

integration('a forward is added and removed through a reviewed, confirmed operation',async t=>{
 const x=await setup(t);
 const review=(await x.agent.post(url+'/preview').send({action:'add',rule:add}).expect(200)).body;
 assert.equal(review.effect,'create');assert.equal(review.targetInstance,'web');assert.equal(review.state,undefined);
 await x.agent.post(url).send({reviewId:review.reviewId,confirm:'192.168.1.50 tcp/80',requestId:'forward-request-0001'}).expect(400);
 await x.agent.post(url).send({reviewId:review.reviewId,confirm:review.confirm,requestId:'forward-request-0001'}).expect(202);
 const added=await settled(x.agent);assert.equal(added.status,'succeeded',added.message);assert.equal(added.kind,'add-forward');
 assert.deepEqual((await x.agent.get(url).expect(200)).body[0].ports.map(p=>p.listenPort),['8080']);
 const removal=(await x.agent.post(url+'/preview').send({action:'remove',rule:{listenAddress:'192.168.1.50',protocol:'tcp',listenPort:'8080'}}).expect(200)).body;
 assert.equal(removal.effect,'delete-forward');
 await x.agent.post(url).send({reviewId:removal.reviewId,confirm:removal.confirm,requestId:'forward-request-0002'}).expect(202);
 assert.equal((await settled(x.agent)).status,'succeeded');assert.deepEqual(x.state.forwards,[]);
 assert.ok(x.calls.includes('DELETE /api/servers/lab/networks/br0/forwards/192.168.1.50/tcp/8080'));
});

integration('a forward changed since review is not applied',async t=>{
 const x=await setup(t);
 const review=(await x.agent.post(url+'/preview').send({action:'add',rule:add}).expect(200)).body;
 x.state.forwards.push({listenAddress:'192.168.1.50',description:'',defaultTarget:'',location:null,ports:[rule('443')]});
 await x.agent.post(url).send({reviewId:review.reviewId,confirm:review.confirm,requestId:'forward-request-0003'}).expect(202);
 const job=await settled(x.agent);assert.equal(job.status,'needs-attention');assert.match(job.message,/changed since review/);
 assert.ok(!x.calls.some(c=>c.startsWith('POST /api/servers/lab/networks/br0/forwards')));
});

integration('forward routes validate input, require an administrator and refuse foreign reviews',async t=>{
 const x=await setup(t);
 await x.agent.post(url+'/preview').send({action:'rename',rule:add}).expect(400);
 await x.agent.post(url+'/preview').send({action:'add',rule:{...add,listenAddress:'nope'}}).expect(400);
 await x.agent.post(url).send({reviewId:'missing',confirm:'x',requestId:'forward-request-0004'}).expect(409);
 const other=request.agent(x.app);await other.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
 const review=(await x.agent.post(url+'/preview').send({action:'add',rule:add}).expect(200)).body;
 await other.post(url).send({reviewId:review.reviewId,confirm:review.confirm,requestId:'forward-request-0005'}).expect(409);
 x.role('viewer');await x.agent.get(url).expect(403);
});
