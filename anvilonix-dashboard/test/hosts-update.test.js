import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';

const SRV='01d55581-84db-4916-91e2-ffc21905c80c',SOLO='9b1f3c2e-0000-4000-8000-000000000001',RUN='0f0e0d0c-0b0a-4908-8706-050403020100';

async function setup(t,o={}){
  const dataDir=await mkdtemp(join(tmpdir(),'hosts-upd-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const members=o.members||[{name:'incus1',status:'Online'},{name:'incus2',status:'Online'}];
  const control={login:async()=>({username:'alice',role:'admin'}),request:async(p)=>{
    if(p==='/api/me')return {username:'alice',role:'admin'};
    if(p==='/api/servers')return [{id:SRV,name:'Incus-Cluster'},{id:SOLO,name:'Solo'}];
    if(p===`/api/servers/${SRV}/cluster`)return {enabled:true,members};
    if(p===`/api/servers/${SOLO}/cluster`)return {enabled:false};
    if(p.includes('/topology/failure-simulation')&&o.gate)await o.gate;
    if(p.includes('/topology/failure-simulation')){if(o.readiness==='slow')throw new DOMException('The operation was aborted due to timeout','TimeoutError');if(o.readiness==='down')throw Object.assign(new Error('x'),{status:503,upstreamMessage:'Cluster mode is unknown'});
      const m=new URL(p,'http://x').searchParams.get('member');simulated.push(m);
      return {summary:{displaced:3,noCapacity:m==='incus2'?o.noCapacity||0:0},workloads:m==='incus1'&&o.stops?[{name:'gitlab',running:true,outcome:'needs-restore'},{name:'web',running:true,outcome:'relocatable'},{name:'old',running:false,outcome:'needs-restore'}]:[{name:'web',running:true,outcome:'relocatable'}]};}
    if(p.endsWith('/ceph/health'))return o.ceph||{configured:false};
    if(p===`/api/servers/${SOLO}/instances`)return [{name:'web',status:'Running'},{name:'db',status:'Stopped'},...(o.runnerOnSolo?[{name:'docker-host',status:'Running',ipv4:'192.168.1.223',host:'Solo'}]:[])];
    if(p===`/api/servers/${SRV}/instances`)return [{name:'web',status:'Running',ipv4:'10.0.0.50',host:'incus1'},...(o.runner?[{name:'docker-host',status:'Running',ipv4:'192.168.1.223',host:'incus2'}]:[])];
    if(p==='/api/alerts')return {active:[]};
    return [];}};
  const calls=[],simulated=[];
  const hosts={request:async(p,opt={})=>{calls.push({p,method:opt.method||'GET',body:opt.body&&JSON.parse(opt.body)});
    if(p==='/healthz')return {ok:true,app:'anvilonix-hosts',version:o.oldHosts?'0.1.0':'0.2.0'};
    if(p.startsWith('/api/plans/os-update')&&o.oldHosts)throw Object.assign(new Error('Upstream HTTP 404'),{status:404});
    if(p.startsWith('/api/plans/incus-upgrade'))return {kind:'incus-upgrade',connection:SRV,members:(o.planMembers||['incus1','incus2']).map(member=>({member,checkedAt:'t',incus:{installed:'1:7.5.1-x',candidate:'1:7.6-x',held:[]}})),skipped:[],target:'1:7.6-x',problems:o.planProblems||[],ready:true,revision:'rev-incus'};
    if(p==='/api/runs/incus-upgrade')return {id:RUN,kind:'incus-upgrade',target:SRV,user:'alice',status:'running',members:['incus1','incus2'],version:'1:7.6-x'};
    if(p.startsWith('/api/plans/os-update')){const solo=p.includes(SOLO),skip=(new URL(p,'http://x').searchParams.get('skip')||'').split(',').filter(Boolean);
      return {connection:solo?SOLO:SRV,members:(solo?['_server']:o.planMembers||['incus1','incus2']).filter(m=>!skip.includes(m)).map(member=>({member,pending:5,security:1,rebootRequired:true,checkedAt:'t',address:'10.0.0.1',fingerprint:'f'})),skipped:skip,problems:o.planProblems||[],ready:!(o.planProblems||[]).length,revision:skip.length?'rev-skip':'rev-1'};}
    if(p==='/api/hosts')return {hosts:[],results:{},activeRun:o.active?{id:RUN,kind:'scan',target:'all',status:'running'}:null};
    if(p==='/api/runs/os-update')return {id:RUN,kind:'os-update',target:SRV,user:'alice',status:'running',members:['incus1','incus2'],stopRequested:false,secret:'x'};
    if(p===`/api/runs/${RUN}`)return {run:{id:RUN,kind:'os-update',target:SRV,status:'running',members:['incus1','incus2']},progress:{hosts:[{member:'incus1',state:'rebooting'},{member:'incus2',state:'pending'}],current:'incus1'}};
    if(p.startsWith(`/api/runs/${RUN}/output`))return {text:'TASK [Upgrade packages]\n',offset:24};
    if(p===`/api/runs/${RUN}/stop`)return {id:RUN,kind:'os-update',status:'running',stopRequested:true};
    if(p==='/api/runs')return [{id:RUN,kind:'os-update',target:SRV,user:'alice',status:'success'}];
    if(p==='/api/key')return {publicKey:'k',fingerprint:'f',setupScript:'s',sourceAddress:o.source===undefined?'192.168.1.223':o.source,instance:o.instance||null};
    throw new Error('unexpected '+p);}};
  const app=createApp({sessionSecret:'t'.repeat(48),controlUrl:'https://control.test',dataDir,apps:{},hostsUrl:'http://hosts.test',hostsToken:'h'.repeat(40)},{clientFactory:origin=>origin==='http://hosts.test'?hosts:control});
  await app.locals.native.ready;const agent=request.agent(app);await agent.post('/api/auth/login').send({username:'alice',password:'x'}).expect(200);
  return {agent,calls,app,simulated};
}
// Reviews are prepared in the background: start one, then poll until it is ready or failed.
async function review(agent,id=SRV,kind='os-update'){
  const base=`/api/workspace/hosts/servers/${id}/${kind}/review`,{reviewId,status}=(await agent.post(base).send({}).expect(202)).body;
  assert.equal(status,'preparing');
  for(let i=0;i<200;i++){const r=(await agent.get(`${base}/${reviewId}`).expect(200)).body;if(r.status!=='preparing')return r;await new Promise(x=>setTimeout(x,5));}
  throw new Error('review never finished');
}

test('a clean review starts only with the typed connection name, once, and is audited',async t=>{
  const {agent,calls,app}=await setup(t);
  const r=await review(agent);
  assert.equal(r.ready,true);assert.deepEqual(r.problems,[]);assert.equal(r.name,'Incus-Cluster');assert.deepEqual(r.skipped,[]);
  assert.match(r.warnings.join('|'),/Could not tell whether Anvilonix Hosts runs on this connection/);
  assert.deepEqual(r.members.map(m=>[m.member,m.status,m.displaced,m.pending]),[['incus1','Online',3,5],['incus2','Online',3,5]]);
  await agent.post(`/api/workspace/hosts/servers/${SRV}/os-update`).send({reviewId:r.reviewId,confirmName:'incus-cluster'}).expect(400).expect(x=>assert.match(x.body.error,/Type Incus-Cluster/));
  const run=(await agent.post(`/api/workspace/hosts/servers/${SRV}/os-update`).send({reviewId:r.reviewId,confirmName:'Incus-Cluster'}).expect(202)).body;
  assert.equal(run.id,RUN);assert.equal(JSON.stringify(run).includes('secret'),false);
  assert.deepEqual(calls.find(c=>c.p==='/api/runs/os-update').body,{connection:SRV,revision:'rev-1',skip:[],user:'alice'});
  await agent.post(`/api/workspace/hosts/servers/${SRV}/os-update`).send({reviewId:r.reviewId,confirmName:'Incus-Cluster'}).expect(409);
  const ops=await app.locals.native.operations();
  assert.equal(ops[0].kind,'host-os-update');assert.match(ops[0].message,/incus1, incus2/);
});

test('problems block the start: unset members, offline members, capacity, Ceph, an active run and Hosts\' own problems',async t=>{
  const a=await setup(t,{members:[{name:'incus1',status:'Online'},{name:'incus2',status:'Online'},{name:'incus3',status:'Offline'}],noCapacity:2,stops:true,ceph:{configured:true,reachable:true,overallStatus:'HEALTH_WARN'},active:true,planProblems:['incus2 was last scanned more than a day ago. Scan again so the review is current.']});
  const r=await review(a.agent);
  assert.equal(r.ready,false);
  for(const p of [/last scanned more than a day ago/,/Another host run is in progress/,/incus3 is not set up in Host access/,/incus2: 2 running instances would not fit/,/Ceph reports HEALTH_WARN/])assert.ok(r.problems.some(x=>p.test(x)),p);
  assert.ok(r.warnings.some(w=>w==='While incus1 is updated, these instances stop: gitlab.'),r.warnings.join('|'));
  assert.deepEqual(r.members.find(m=>m.member==='incus1').stops,['gitlab']);
  await a.agent.post(`/api/workspace/hosts/servers/${SRV}/os-update`).send({reviewId:r.reviewId,confirmName:'Incus-Cluster'}).expect(409).expect(x=>assert.match(x.body.error,/found problems/));
  const b=await setup(t,{members:[{name:'incus1',status:'Evacuated'},{name:'incus2',status:'Online'}],readiness:'down',ceph:{configured:true,reachable:false}});
  const rb=await review(b.agent);
  for(const p of [/incus1 is Evacuated/,/what evacuation would stop could not be checked \(Cluster mode is unknown\)/,/Ceph health could not be read/])assert.ok(rb.problems.some(x=>p.test(x)),p);
});

test('a standalone review warns which running instances restart',async t=>{
  const {agent}=await setup(t);
  const r=await review(agent,SOLO);
  assert.equal(r.clustered,false);assert.equal(r.ready,true);assert.deepEqual(r.members.map(m=>m.member),['_server']);
  assert.ok(r.warnings.some(w=>/standalone server.*running instances stop and start again: web\.$/.test(w)),r.warnings.join('|'));
});

test('run status, output and stop relay the runner with bounded fields',async t=>{
  const {agent,calls}=await setup(t);
  const s=(await agent.get(`/api/workspace/hosts/runs/${RUN}`).expect(200)).body;
  assert.deepEqual(s.progress,{hosts:[{member:'incus1',state:'rebooting'},{member:'incus2',state:'pending'}],current:'incus1'});
  assert.deepEqual((await agent.get(`/api/workspace/hosts/runs/${RUN}/output?offset=10`).expect(200)).body,{text:'TASK [Upgrade packages]\n',offset:24});
  assert.equal(calls.at(-1).p,`/api/runs/${RUN}/output?offset=10`);
  assert.equal((await agent.post(`/api/workspace/hosts/runs/${RUN}/stop`).expect(200)).body.stopRequested,true);
  await agent.get('/api/workspace/hosts/runs/..%2Fkey').expect(400);
  assert.equal((await agent.get('/api/workspace/hosts').expect(200)).body.runs[0].status,'success');
});

test('an Anvilonix Hosts without update support is reported as outdated, and the page shows its version',async t=>{
  const {agent}=await setup(t,{oldHosts:true});
  const r=await review(agent);assert.equal(r.status,'failed');assert.match(r.error,/does not support this yet\. Update it/);
  assert.equal((await agent.get('/api/workspace/hosts').expect(200)).body.version,'0.1.0');
});

test('a failure-readiness check that times out becomes a problem, not a failed review',async t=>{
  const {agent}=await setup(t,{readiness:'slow'});
  const r=await review(agent);
  assert.equal(r.ready,false);assert.ok(r.problems.some(p=>/what evacuation would stop could not be checked \(Incus Control took too long\)\. Try again\./.test(p)),r.problems.join('|'));
});

test('starting a review answers at once while Control is still working, and other sessions cannot read it',async t=>{
  let release;const gate=new Promise(r=>{release=r;});
  const {agent,app}=await setup(t,{gate});
  const base=`/api/workspace/hosts/servers/${SRV}/os-update/review`;
  const {reviewId}=(await agent.post(base).send({}).expect(202)).body;
  assert.equal((await agent.get(`${base}/${reviewId}`).expect(200)).body.status,'preparing');
  await agent.post(`/api/workspace/hosts/servers/${SRV}/os-update`).send({reviewId,confirmName:'Incus-Cluster'}).expect(409);
  const other=request.agent(app);await other.post('/api/auth/login').send({username:'alice',password:'x'}).expect(200);
  await other.get(`${base}/${reviewId}`).expect(404);
  release();
  let r;for(let i=0;i<200;i++){r=(await agent.get(`${base}/${reviewId}`).expect(200)).body;if(r.status!=='preparing')break;await new Promise(x=>setTimeout(x,5));}
  assert.equal(r.status,'ready');assert.equal(r.ready,true);
});

test('the member running Anvilonix Hosts is skipped: found by address, or by HOSTS_INSTANCE',async t=>{
  const a=await setup(t,{runner:true});
  const r=await review(a.agent);
  assert.equal(r.ready,true);
  assert.deepEqual(r.skipped.map(x=>x.member),['incus2']);assert.match(r.skipped[0].reason,/It runs docker-host.*found by its address 192\.168\.1\.223/);
  assert.deepEqual(r.members.map(m=>m.member),['incus1']);
  assert.deepEqual(a.simulated,['incus1']);
  assert.ok(a.calls.some(c=>c.p===`/api/plans/os-update?connection=${SRV}&skip=incus2`));
  await a.agent.post(`/api/workspace/hosts/servers/${SRV}/os-update`).send({reviewId:r.reviewId,confirmName:'Incus-Cluster'}).expect(202);
  assert.deepEqual(a.calls.find(c=>c.p==='/api/runs/os-update').body,{connection:SRV,revision:'rev-skip',skip:['incus2'],user:'alice'});
  assert.match((await a.app.locals.native.operations())[0].message,/skipped incus2, which runs Anvilonix Hosts/);
  // HOSTS_INSTANCE wins over the address, and a CIDR source address is never matched.
  const b=await setup(t,{runner:true,instance:'docker-host',source:'192.168.1.0/24'});
  assert.match((await review(b.agent)).skipped[0].reason,/found by HOSTS_INSTANCE/);
  const c=await setup(t,{runner:true,source:'192.168.1.0/24'});
  assert.deepEqual((await review(c.agent)).skipped,[]);
  const d=await setup(t,{instance:'missing'});
  assert.ok((await review(d.agent)).warnings.some(w=>/HOSTS_INSTANCE is missing, but this connection has no instance by that name/.test(w)));
});

test('a standalone server that runs Anvilonix Hosts cannot be updated from here',async t=>{
  const {agent}=await setup(t,{runnerOnSolo:true});
  const r=await review(agent,SOLO);
  assert.equal(r.ready,false);assert.match(r.problems.join('|'),/Anvilonix Hosts runs in docker-host on this server/);
});

test('an Incus upgrade review needs every member set up and online, starts once, and is audited',async t=>{
  const {agent,calls,app}=await setup(t);
  const r=await review(agent,SRV,'incus-upgrade');
  assert.equal(r.kind,'incus-upgrade');assert.equal(r.ready,true);assert.equal(r.target,'1:7.6-x');
  assert.deepEqual(r.members.map(m=>[m.member,m.installed,m.candidate,m.status]),[['incus1','1:7.5.1-x','1:7.6-x','Online'],['incus2','1:7.5.1-x','1:7.6-x','Online']]);
  assert.match(r.warnings[0],/Running instances keep running/);
  // A review of one kind cannot start the other.
  const os=await review(agent);
  await agent.post(`/api/workspace/hosts/servers/${SRV}/incus-upgrade`).send({reviewId:os.reviewId,confirmName:'Incus-Cluster'}).expect(409);
  const run=(await agent.post(`/api/workspace/hosts/servers/${SRV}/incus-upgrade`).send({reviewId:r.reviewId,confirmName:'Incus-Cluster'}).expect(202)).body;
  assert.equal(run.kind,'incus-upgrade');assert.equal(run.version,'1:7.6-x');
  assert.deepEqual(calls.find(c=>c.p==='/api/runs/incus-upgrade').body,{connection:SRV,revision:'rev-incus',skip:[],user:'alice'});
  assert.match((await app.locals.native.operations())[0].message,/^Incus upgrade to 1:7\.6-x started on incus1, incus2/);
  const b=await setup(t,{planMembers:['incus1'],members:[{name:'incus1',status:'Online'},{name:'incus2',status:'Evacuated'}]});
  const rb=await review(b.agent,SRV,'incus-upgrade');
  assert.equal(rb.ready,false);
  assert.ok(rb.problems.some(p=>/incus2 is not set up in Host access\. Every member must be upgraded together/.test(p)),rb.problems.join('|'));
  assert.ok(rb.problems.some(p=>/incus2 is Evacuated/.test(p)));
  await agent.post(`/api/workspace/hosts/servers/${SRV}/reboot/review`).send({}).expect(404);
});
