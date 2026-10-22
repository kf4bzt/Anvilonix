import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {createApp} from '../app.js';

const servers=[{id:'a',apiUrl:'https://cluster:8443',fingerprint:'AA:BB'},{id:'b',apiUrl:'https://other:8443',fingerprint:'AA:BB'}];
const raw={capabilities:{protectionInventory:true},sources:[{id:'src',name:'Lab',type:'incus',apiUrl:'https://cluster:8443/',fingerprint:'aabb'}],resources:[],schedules:[],runs:[]};
integration('policy requests bind to a matched source and use a freshly minted workspace code',async t=>{
  let role='admin',forwarded;const control={login:async()=>({username:'alice',role}),request:async p=>p==='/api/me'?{username:'alice',role}:p==='/api/servers'?servers:[]};
  const factory=url=>url.includes('backups')?{request:async(p,o)=>{if(p==='/api/status')return raw;forwarded={path:p,body:JSON.parse(o.body)};return {revision:'review'};}}:control;
  const app=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{backups:{secret:'s'.repeat(48)}},backupsUrl:'https://backups',backupsToken:'readonly'},{clientFactory:factory});
  const agent=request.agent(app),path=a=>'/api/workspace/protection/policies/'+a;
  await agent.post(path('preview')).send({}).expect(401);await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  await agent.post(path('preview')).send({sourceId:'src',serverId:'b'}).expect(409);await agent.post(path('nope')).send({}).expect(404);assert.equal(forwarded,undefined);
  const policy={enabled:true,kind:'daily'};await agent.post(path('preview')).send({sourceId:'src',serverId:'a',policy,code:'attacker',expectedSource:{apiUrl:'https://evil'}}).expect(200);
  assert.equal(forwarded.path,'/api/workspace-policies/preview');assert.match(forwarded.body.code,/^[A-Za-z0-9_-]{43}$/);assert.notEqual(forwarded.body.code,'attacker');
  assert.equal(forwarded.body.expectedSource.apiUrl,raw.sources[0].apiUrl);assert.deepEqual(forwarded.body.policy,policy);assert.equal(forwarded.body.sourceId,'src');
  await agent.post(path('apply')).send({sourceId:'src',serverId:'a',policy,revision:'r',confirmName:'Lab'}).expect(200);assert.equal(forwarded.path,'/api/workspace-policies/apply');assert.equal(forwarded.body.confirmName,'Lab');
});

integration('backup deletion binds to a matched source and mints a recovery-scoped code',async t=>{
  let forwarded;const control={login:async()=>({username:'alice',role:'admin'}),request:async p=>p==='/api/me'?{username:'alice',role:'admin'}:p==='/api/servers'?servers:[]};
  const factory=url=>url.includes('backups')?{request:async(p,o)=>{if(p==='/api/status')return raw;forwarded={path:p,body:JSON.parse(o.body)};return {ok:true};}}:control;
  const app=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{backups:{secret:'s'.repeat(48)}},backupsUrl:'https://backups',backupsToken:'readonly'},{clientFactory:factory});
  const agent=request.agent(app),path=a=>'/api/workspace/protection/backup-deletion/'+a;
  await agent.post(path('apply')).send({}).expect(401);await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  await agent.post(path('apply')).send({sourceId:'src',serverId:'b'}).expect(409);await agent.post(path('nope')).send({}).expect(404);assert.equal(forwarded,undefined);
  await agent.post(path('apply')).send({sourceId:'src',serverId:'a',instance:'web',backupName:'a',revision:'r',confirmName:'web/a',acknowledgeLastCopy:true,code:'attacker',expectedSource:{apiUrl:'https://evil'}}).expect(200);
  assert.equal(forwarded.path,'/api/workspace-backup-deletion/apply');assert.notEqual(forwarded.body.code,'attacker');assert.equal(forwarded.body.expectedSource.apiUrl,raw.sources[0].apiUrl);assert.equal(forwarded.body.confirmName,'web/a');assert.equal(forwarded.body.acknowledgeLastCopy,true);
});

integration('destination management mints a destination-scoped code, forwards only its fields and needs an administrator',async t=>{
  let forwarded,role='admin';const control={login:async()=>({username:'alice',role}),request:async p=>p==='/api/me'?{username:'alice',role}:p==='/api/servers'?servers:[]};
  const factory=url=>url.includes('backups')?{request:async(p,o)=>{if(p==='/api/status')return raw;forwarded={path:p,body:JSON.parse(o.body)};return {ok:true};}}:control;
  const app=createApp({sessionSecret:'x'.repeat(48),controlUrl:'https://control',apps:{backups:{secret:'s'.repeat(48)}},backupsUrl:'https://backups',backupsToken:'readonly'},{clientFactory:factory});
  const agent=request.agent(app),path=a=>'/api/workspace/protection/destinations/'+a;
  await agent.post(path('list')).send({}).expect(401);await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  await agent.post(path('nope')).send({}).expect(404);assert.equal(forwarded,undefined);
  await agent.post(path('save')).send({id:'t1',name:'Garage',config:{endpoint:'s3.lab.test'},secret:{accessKey:'AK',secretKey:'SK'},code:'attacker',sourceId:'src',expectedSource:{apiUrl:'https://evil'}}).expect(200);
  assert.equal(forwarded.path,'/api/workspace-targets/save');assert.match(forwarded.body.code,/^[A-Za-z0-9_-]{43}$/);assert.notEqual(forwarded.body.code,'attacker');
  assert.deepEqual(Object.keys(forwarded.body).sort(),['code','config','id','name','secret'].sort());assert.deepEqual(forwarded.body.secret,{accessKey:'AK',secretKey:'SK'});
  role='viewer';await agent.post(path('list')).send({}).expect(403);
});
