import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
import {resultsView,hostsView} from '../lib/hosts.js';

const CLUSTER='01d55581-84db-4916-91e2-ffc21905c80c',SOLO='9b1f3c2e-0000-4000-8000-000000000001';
const result={checkedAt:'2026-11-18T12:00:00Z',ok:true,error:null,packages:{pending:5,security:2},rebootRequired:true,incus:{installed:'1:6.18',candidate:'1:6.19',running:'6.18',zabbly:true},kernel:'6.1.0',uptimeSeconds:100,serverName:'incus1',memberMatches:true,runId:'r',secret:'x'};

async function setup(t,{role='admin',hosts=true,hostsDown=false}={}){
  const dataDir=await mkdtemp(join(tmpdir(),'hosts-dash-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const control={login:async()=>({username:'alice',role}),request:async(p)=>{
    if(p==='/api/me')return {username:'alice',role};
    if(p==='/api/servers')return [{id:CLUSTER,name:'Cluster'},{id:SOLO,name:'Solo'}];
    if(p===`/api/servers/${CLUSTER}/cluster`)return {enabled:true,members:[{name:'incus1'},{name:'incus2'}]};
    if(p===`/api/servers/${SOLO}/cluster`)return {enabled:false};
    if(p==='/api/alerts')return {active:[]};
    return [];}};
  const calls=[];
  const hostsFake={request:async(p,o={})=>{
    calls.push({p,method:o.method||'GET',body:o.body&&JSON.parse(o.body),auth:hostsFake.auth});
    if(hostsDown)throw new Error('ECONNREFUSED');
    if(p==='/api/key')return {publicKey:'ssh-ed25519 PUB anvilonix-hosts',fingerprint:'SHA256:runner',sourceAddress:null,setupScript:'sudo sh -eu',privateKeyPath:'/no'};
    if(p==='/api/hosts')return {hosts:[{connection:CLUSTER,member:'incus1',address:'10.0.0.1',port:22,hostKey:{type:'ssh-ed25519',fingerprint:'SHA256:ed',key:'AAAA'},pinnedAt:'t',pinnedBy:'alice'}],results:{[CLUSTER]:{incus1:result}},scanning:false};
    if(p==='/api/keyscan')return {reviewId:'rev-1',address:'10.0.0.2',port:22,keys:[{type:'ssh-ed25519',fingerprint:'SHA256:ed2'}]};
    if(p.startsWith('/api/hosts/')&&o.method==='PUT'){const [,,,connection,member]=p.split('/');return {connection,member:decodeURIComponent(member),address:'10.0.0.2',port:22,hostKey:{type:'ssh-ed25519',fingerprint:'SHA256:ed2'},pinnedAt:'t',pinnedBy:'alice'};}
    if(p.startsWith('/api/hosts/')&&o.method==='DELETE')throw Object.assign(new Error('x'),{status:404,upstreamMessage:'That host is not set up'});
    if(p==='/api/scan')return {run:{status:'success'},results:{[CLUSTER]:{incus1:result}}};
    throw new Error('unexpected '+p);}};
  const app=createApp({sessionSecret:'t'.repeat(48),controlUrl:'https://control.test',dataDir,apps:{},...(hosts?{hostsUrl:'http://hosts.test:8086',hostsToken:'h'.repeat(40)}:{})},{clientFactory:(origin,opts)=>{if(origin==='http://hosts.test:8086'){hostsFake.auth=opts?.authorization;return hostsFake;}return control;}});
  await app.locals.native.ready;const agent=request.agent(app);await agent.post('/api/auth/login').send({username:'alice',password:'x'}).expect(200);
  return {agent,calls};
}

test('views keep known fields, drop key material and invalid names',()=>{
  const v=resultsView({[CLUSTER]:{incus1:result,'bad name':result},'../x':{a:result}});
  assert.deepEqual(Object.keys(v),[CLUSTER]);assert.deepEqual(Object.keys(v[CLUSTER]),['incus1']);
  assert.equal(v[CLUSTER].incus1.packages.security,2);assert.equal(JSON.stringify(v).includes('secret'),false);
  assert.equal(JSON.stringify(hostsView({hosts:[{connection:CLUSTER,member:'_server',address:'h',port:22,hostKey:{type:'ssh-ed25519',fingerprint:'f',key:'AAAA'}}]})).includes('AAAA'),false);
  assert.deepEqual(resultsView(null),{});
});

test('the page lists connections with their members, the runner key and results, using the bearer token',async t=>{
  const {agent,calls}=await setup(t);
  const r=(await agent.get('/api/workspace/hosts').expect(200)).body;
  assert.equal(r.configured,true);assert.equal(r.reachable,true);
  assert.deepEqual(r.connections,[{id:CLUSTER,name:'Cluster',clustered:true,members:['incus1','incus2']},{id:SOLO,name:'Solo',clustered:false,members:['_server']}]);
  assert.equal(r.key.fingerprint,'SHA256:runner');assert.equal(JSON.stringify(r).includes('privateKeyPath'),false);assert.equal(JSON.stringify(r).includes('AAAA'),false);
  assert.equal(r.results[CLUSTER].incus1.incus.candidate,'1:6.19');
  assert.equal(calls[0].auth,`Bearer ${'h'.repeat(40)}`);
  const d=(await agent.get('/api/dashboard').expect(200)).body;
  assert.equal(d.hostUpdates.status,'connected');assert.equal(d.hostUpdates.data.results[CLUSTER].incus1.packages.pending,5);
});

test('pinning checks the member against Control and records who pinned it',async t=>{
  const {agent,calls}=await setup(t);
  const scan=(await agent.post('/api/workspace/hosts/keyscan').send({address:'10.0.0.2',port:22}).expect(200)).body;
  assert.deepEqual(scan.keys,[{type:'ssh-ed25519',fingerprint:'SHA256:ed2'}]);
  await agent.put(`/api/workspace/hosts/servers/${CLUSTER}/members/incus9`).send({reviewId:'rev-1',fingerprint:'SHA256:ed2'}).expect(409).expect(r=>assert.match(r.body.error,/not a member of Cluster/));
  await agent.put(`/api/workspace/hosts/servers/${SOLO}/members/incus1`).send({reviewId:'rev-1',fingerprint:'SHA256:ed2'}).expect(409).expect(r=>assert.match(r.body.error,/standalone/));
  await agent.put('/api/workspace/hosts/servers/unknown/members/incus1').send({reviewId:'rev-1',fingerprint:'SHA256:ed2'}).expect(404);
  const saved=(await agent.put(`/api/workspace/hosts/servers/${CLUSTER}/members/incus2`).send({reviewId:'rev-1',fingerprint:'SHA256:ed2'}).expect(200)).body;
  assert.equal(saved.member,'incus2');
  assert.deepEqual(calls.find(c=>c.method==='PUT').body,{reviewId:'rev-1',fingerprint:'SHA256:ed2',user:'alice'});
  await agent.put(`/api/workspace/hosts/servers/${SOLO}/members/_server`).send({reviewId:'rev-1',fingerprint:'SHA256:ed2'}).expect(200);
});

test('scan and remove relay the runner, keeping its reasons',async t=>{
  const {agent,calls}=await setup(t);
  assert.deepEqual((await agent.get('/api/workspace/hosts/scan').expect(200)).body,{status:'none'});
  assert.deepEqual((await agent.post('/api/workspace/hosts/scan').send({serverId:CLUSTER}).expect(202)).body,{status:'running'});
  let r;for(let i=0;i<100;i++){r=(await agent.get('/api/workspace/hosts/scan').expect(200)).body;if(r.status!=='running')break;await new Promise(x=>setTimeout(x,5));}
  assert.equal(r.status,'done');assert.equal(r.runStatus,'success');assert.equal(r.results[CLUSTER].incus1.packages.pending,5);
  assert.deepEqual(calls.find(c=>c.p==='/api/scan').body,{connection:CLUSTER,user:'alice'});
  await agent.post('/api/workspace/hosts/scan').send({member:'incus1'}).expect(400);
  await agent.delete(`/api/workspace/hosts/servers/${CLUSTER}/members/incus1`).expect(404).expect(r=>assert.equal(r.body.error,'That host is not set up'));
});

test('not configured, unreachable, and non-admin roles',async t=>{
  const off=await setup(t,{hosts:false});
  assert.deepEqual((await off.agent.get('/api/workspace/hosts').expect(200)).body,{configured:false});
  await off.agent.post('/api/workspace/hosts/scan').send({}).expect(404);
  assert.equal((await off.agent.get('/api/dashboard').expect(200)).body.hostUpdates.status,'unconfigured');
  const down=await setup(t,{hostsDown:true});
  const r=(await down.agent.get('/api/workspace/hosts').expect(200)).body;
  assert.equal(r.reachable,false);assert.match(r.error,/did not answer/);
  await down.agent.post('/api/workspace/hosts/scan').send({}).expect(202);
  let d;for(let i=0;i<100;i++){d=(await down.agent.get('/api/workspace/hosts/scan')).body;if(d.status!=='running')break;await new Promise(x=>setTimeout(x,5));}
  assert.equal(d.status,'failed');assert.match(d.error,/did not answer/);
  const viewer=await setup(t,{role:'viewer'});
  await viewer.agent.get('/api/workspace/hosts').expect(403);
  assert.equal((await viewer.agent.get('/api/dashboard').expect(200)).body.hostUpdates,undefined);
});
