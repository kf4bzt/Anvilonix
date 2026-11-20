import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {integration} from './_integration.js';
import {maintenanceRequest,windowView} from '../lib/maintenance.js';
import {servicesView,publicStatusView,overall} from '../lib/serviceStatus.js';
import {scopeText,coversInstance} from '../public/workspace/maintenance-windows-ui.js';
import {createApp} from '../app.js';

test('maintenance requests are checked before Control sees them',()=>{
  assert.deepEqual(maintenanceRequest({scope:{kind:'instance',serverId:'lab',name:'web'},durationMinutes:60,reason:' Upgrade '}),{scope:{kind:'instance',serverId:'lab',name:'web'},reason:'Upgrade',durationMinutes:60});
  const timed=maintenanceRequest({scope:{kind:'all'},durationMinutes:30,startsAt:'2026-11-21T10:00:00Z'});
  assert.deepEqual([timed.startsAt,timed.endsAt,timed.durationMinutes],['2026-11-21T10:00:00.000Z','2026-11-21T10:30:00.000Z',undefined]);
  for(const bad of [{scope:{kind:'x'},durationMinutes:5},{scope:{kind:'server'},durationMinutes:5},{scope:{kind:'service'},durationMinutes:5},{scope:{kind:'all'},durationMinutes:0},{scope:{kind:'all'},durationMinutes:20000},{scope:{kind:'all'},durationMinutes:5,reason:'a\nb'},{scope:{kind:'all'},durationMinutes:5,startsAt:'soon'}])assert.throws(()=>maintenanceRequest(bad),e=>e.statusCode===400);
  assert.equal(windowView({id:'w',scope:{kind:'all'},startsAt:'2026-11-21T10:00:00Z',endsAt:'2026-11-21T11:00:00Z',endedAt:'2026-11-21T10:20:00Z',state:'ended'}).endsAt,'2026-11-21T10:20:00Z');
  assert.equal(scopeText({kind:'instance',serverId:'lab',name:'web'},()=>'Lab'),'Instance web on Lab');
  assert.equal(coversInstance({scope:{kind:'server',serverId:'lab'}},'lab','web'),true);
  assert.equal(coversInstance({scope:{kind:'instance',serverId:'lab',name:'db'}},'lab','web'),false);
});

test('status page: maintenance shows what and when, never why',()=>{
  const now=Date.now(),iso=t=>new Date(t).toISOString();
  const v=servicesView({generatedAt:iso(now),services:[{name:'RustFS',state:'down',uptime:{},maintenance:{until:iso(now+3600000),reason:'Disk swap in rack 2'}},{name:'Gitea',state:'up',uptime:{}}],incidents:[{name:'RustFS',start:iso(now-60000),end:null,maintenance:true}],maintenance:[{scope:{kind:'service',name:'RustFS'},reason:'Disk swap in rack 2',startsAt:iso(now-60000),endsAt:iso(now+3600000)}]});
  const p=publicStatusView(v);
  assert.equal(p.overall,'operational','a service under maintenance does not make it an outage');
  assert.equal(p.services[0].state,'maintenance');
  assert.equal(JSON.stringify(p).includes('rack 2'),false);
  assert.deepEqual(p.incidents[0],{name:'RustFS',start:iso(now-60000),end:null,maintenance:true});
  assert.equal(overall([{state:'down'}],[{scope:{kind:'all'},startsAt:iso(now-1),endsAt:iso(now+60000)}]),'maintenance');
});

function control(log){
  const tokens=[],windows=[];
  return {login:async()=>({username:'alice',role:'admin'}),request:async(p,o={})=>{log.push([o.method||'GET',p]);const b=o.body?JSON.parse(o.body):{};
    if(p==='/api/me')return {username:'alice',role:'admin'};
    if(p==='/api/tokens'&&o.method==='POST'){const t={id:'abcdef012345',name:b.name,role:b.role,prefix:'anx_abcdef012345',createdAt:'2026-11-20T00:00:00Z',createdBy:'alice',expiresAt:null,lastUsedAt:null,hash:'secret-hash'};tokens.push(t);return {...t,token:`anx_abcdef012345_${'x'.repeat(43)}`};}
    if(p==='/api/tokens')return tokens;
    if(p.startsWith('/api/tokens/'))return {ok:true};
    if(p==='/api/maintenance'&&o.method==='POST'){const w={id:'w1',...b,startsAt:b.startsAt||new Date().toISOString(),endsAt:b.endsAt||new Date(Date.now()+b.durationMinutes*60000).toISOString(),createdBy:'alice'};windows.push(w);return w;}
    if(p==='/api/maintenance')return windows.map(w=>({...w,state:'active'}));
    if(p==='/api/maintenance/w1/end')return {...windows[0],state:'ended',endedAt:new Date().toISOString()};
    return [];}};
}
integration('token and maintenance routes: administrators manage, viewers only read maintenance',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'tm-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const log=[],c=control(log);
  const agent=request.agent(createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control',dataDir,apps:{}},{clientFactory:()=>c}));
  await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  await agent.post('/api/workspace/api-tokens').send({name:'Script',role:'admin'}).expect(400);
  const made=(await agent.post('/api/workspace/api-tokens').send({name:'Deploy',role:'operator',expiresInDays:90}).expect(201)).body;
  assert.match(made.token,/^anx_/);assert.equal(JSON.stringify(made).includes('secret-hash'),false);
  assert.deepEqual(log.find(([m,p])=>m==='POST'&&p==='/api/tokens'),['POST','/api/tokens']);
  assert.equal((await agent.get('/api/workspace/api-tokens').expect(200)).body[0].name,'Deploy');
  await agent.delete('/api/workspace/api-tokens/not-hex').expect(400);
  await agent.delete('/api/workspace/api-tokens/abcdef012345').expect(200);
  await agent.post('/api/workspace/maintenance').send({scope:{kind:'nope'},durationMinutes:30}).expect(400);
  const w=(await agent.post('/api/workspace/maintenance').send({scope:{kind:'all'},durationMinutes:30,reason:'Upgrade'}).expect(201)).body;
  assert.equal(w.state,'active');
  assert.equal((await agent.get('/api/workspace/maintenance').expect(200)).body.length,1);
  assert.equal((await agent.post('/api/workspace/maintenance/w1/end').expect(200)).body.state,'ended');
});

integration('the wall display can use a viewer token; an admin or rejected token is explained',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'disp-tok-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  let role='viewer',reject=false;const auths=[];
  const factory=(url,opts={})=>({login:async()=>({username:'alice',role:'admin'}),request:async p=>{auths.push(opts.authorization||'');if(opts.authorization){if(reject)throw Object.assign(new Error('x'),{status:401});if(p==='/api/me')return {username:'token:Wall',role};}if(p==='/api/me')return {username:'alice',role:'admin'};return [];}});
  const app=createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control',dataDir,displayToken:`anx_${'a'.repeat(12)}_${'b'.repeat(43)}`,apps:{}},{clientFactory:factory});
  const admin=request.agent(app);await admin.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  assert.equal((await admin.get('/api/workspace/display-keys').expect(200)).body.configured,true);
  const {key}=(await admin.post('/api/workspace/display-keys').send({name:'TV'}).expect(201)).body;
  const tv=request.agent(app);await tv.post('/api/display/session').send({key}).expect(200);
  assert.equal((await tv.get('/api/auth/me').expect(200)).body.role,'viewer');
  assert.ok(auths.includes(`Bearer anx_${'a'.repeat(12)}_${'b'.repeat(43)}`));
  role='admin';
  const app2=createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control',dataDir,displayToken:`anx_${'a'.repeat(12)}_${'b'.repeat(43)}`,apps:{}},{clientFactory:factory});
  const tv2=request.agent(app2);await tv2.post('/api/display/session').send({key}).expect(200);
  assert.match((await tv2.get('/api/auth/me').expect(503)).body.error,/must not have the administrator role/);
  role='viewer';reject=true;
  const app3=createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control',dataDir,displayToken:`anx_${'a'.repeat(12)}_${'b'.repeat(43)}`,apps:{}},{clientFactory:factory});
  const tv3=request.agent(app3);await tv3.post('/api/display/session').send({key}).expect(200);
  assert.match((await tv3.get('/api/auth/me').expect(503)).body.error,/rejected the wall display token/);
});
test('overall: one service down and another under maintenance is a partial outage, not major',()=>{
  assert.equal(overall([{state:'down'},{state:'up',maintenance:{until:'x'}}]),'partial');
  assert.equal(overall([{state:'down'},{state:'down'}]),'major');
});
