import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {integration} from './_integration.js';
import {servicesView,publicStatusView,overall} from '../lib/serviceStatus.js';
import {createStatusPage} from '../lib/statusPage.js';
import {historyRequest} from '../lib/history.js';
import {formatValue} from '../public/workspace/history-chart.js';
import {uptimeText,durationText} from '../public/workspace/service-status-ui.js';
import {createApp} from '../app.js';

const raw={generatedAt:'2026-11-20T12:00:00Z',services:[{name:'RustFS',url:'http://10.0.0.5:9000/health',state:'down',checkedAt:'2026-11-20T12:00:00Z',latencyMs:12,error:'HTTP 502 from internal host',downSince:'2026-11-20T11:50:00Z',uptime:{'24h':99.31,'7d':99.9,'30d':null},avgLatencyMs24h:40},{name:'Gitea',url:'https://git.lab',state:'up',uptime:{'24h':100,'7d':101,'30d':'x'}}],incidents:[{name:'RustFS',start:'2026-11-20T11:50:00Z',end:null,error:'HTTP 502'},{name:'x',start:'bad'}]};

test('service views: full for signed-in users, public without addresses, errors or timings',()=>{
  const v=servicesView(raw);
  assert.equal(v.services[0].url,'http://10.0.0.5:9000/health');
  assert.deepEqual(v.services[1].uptime,{'24h':100,'7d':null,'30d':null});
  assert.equal(v.incidents.length,1);
  const p=publicStatusView(v,{title:'Home lab'});
  assert.equal(p.overall,'partial');assert.equal(p.title,'Home lab');
  const text=JSON.stringify(p);
  for(const secret of ['10.0.0.5','git.lab','HTTP 502','latencyMs','avgLatency','downSince'])assert.equal(text.includes(secret),false,secret);
  assert.deepEqual(p.incidents,[{name:'RustFS',start:'2026-11-20T11:50:00Z',end:null}]);
  assert.equal(overall([]),'none');assert.equal(overall([{state:'up'},{state:'up'}]),'operational');assert.equal(overall([{state:'up'},{state:'failing'}]),'degraded');assert.equal(overall([{state:'down'}]),'major');assert.equal(overall([{state:'pending'}]),'checking');
  assert.throws(()=>servicesView({}),e=>e.statusCode===502);
});

test('service history series, units and formatting',()=>{
  assert.deepEqual(historyRequest({kind:'service',id:'RustFS',range:'7d'}).keys,['service:RustFS:up','service:RustFS:latency']);
  assert.equal(formatValue(1,'ratio'),'100%');assert.equal(formatValue(0.9951,'ratio'),'99.51%');assert.equal(formatValue(0,'ratio'),'0%');
  assert.equal(formatValue(42.4,'ms'),'42 ms');assert.equal(formatValue(1500,'ms'),'1.5 s');
  assert.equal(uptimeText(100),'100%');assert.equal(uptimeText(99.954),'99.95%');assert.equal(uptimeText(97.25),'97.3%');assert.equal(uptimeText(null),'—');
  assert.equal(durationText(12*60000),'12 min');assert.equal(durationText(125*60000),'2 h 5 min');assert.equal(durationText(26*3600000),'1 d 2 h');
});

test('the status page key: shown once, stored as a hash, replaced or turned off',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'status-page-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const s=createStatusPage(dir);
  assert.deepEqual(await s.get(),{enabled:false});
  const k1=await s.create('alice');
  assert.equal((await readFile(join(dir,'status-page.json'),'utf8')).includes(k1),false);
  assert.equal(await s.verify(k1),true);assert.equal(await s.verify('x'.repeat(32)),false);assert.equal(await s.verify(null),false);
  const k2=await s.create('bob');
  assert.equal(await s.verify(k1),false);assert.equal(await s.verify(k2),true);
  assert.equal((await createStatusPage(dir).get()).createdBy,'bob');
  await s.revoke();assert.equal(await s.verify(k2),false);assert.deepEqual(await s.get(),{enabled:false});
});

integration('routes: services for signed-in users; the public page needs the key and limits wrong ones',async t=>{
  const dataDir=await mkdtemp(join(tmpdir(),'status-routes-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));
  let calls=0;
  const monitoring={request:async p=>{if(p==='/api/services/status'){calls++;return raw;}return {snapshot:null};}};
  const control={login:async()=>({username:'alice',role:'admin'}),request:async p=>p==='/api/me'?{username:'alice',role:'admin'}:[]};
  const app=createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control',dataDir,monitoringUrl:'https://monitor',monitorUsername:'u',monitorPassword:'p',apps:{}},{clientFactory:url=>url.includes('monitor')?monitoring:control});
  const agent=request.agent(app);
  await agent.get('/api/monitoring/services').expect(401);
  await agent.post('/api/auth/login').send({username:'alice',password:'pw'}).expect(200);
  assert.equal((await agent.get('/api/monitoring/services').expect(200)).body.services[0].url,'http://10.0.0.5:9000/health');
  assert.deepEqual((await agent.get('/api/workspace/status-page').expect(200)).body,{available:true,enabled:false});
  await request(app).get('/api/public/status').set('x-status-key','y'.repeat(32)).expect(401);
  const {key}=(await agent.post('/api/workspace/status-page').expect(201)).body;
  assert.ok(key.length>=30);
  const pub=await request(app).get('/api/public/status').set('x-status-key',key).expect(200);
  assert.equal(pub.body.overall,'partial');assert.equal(JSON.stringify(pub.body).includes('10.0.0.5'),false);
  assert.equal(pub.headers['x-robots-tag'],'noindex');
  // Cached for 30 seconds across viewers.
  const before=calls;await request(app).get('/api/public/status').set('x-status-key',key).expect(200);assert.equal(calls,before);
  // The key in a query string is ignored: only the header counts.
  await request(app).get(`/api/public/status?key=${key}`).expect(401);
  await agent.delete('/api/workspace/status-page').expect(200);
  await request(app).get('/api/public/status').set('x-status-key',key).expect(401);
  for(let i=0;i<8;i++)await request(app).get('/api/public/status').set('x-status-key','z'.repeat(32));
  await request(app).get('/api/public/status').set('x-status-key','z'.repeat(32)).expect(429);
  // The page itself is a static file.
  const html=await request(app).get('/status/').expect(200);assert.match(html.text,/status\.js/);
});

test('certificates are projected and checked, and never reach the public status page',()=>{
  const raw={generatedAt:'2026-11-23T00:00:00Z',services:[{name:'Gitea',url:'https://git.example.com/',state:'up',uptime:{}}],incidents:[],
    certificates:[{name:'Gitea',host:'git.example.com',port:443,source:'service',validTo:'2026-12-03T00:00:00.000Z',daysLeft:9.5,level:'warning',issuer:"Let's Encrypt",trusted:true,nameMatches:true,error:null,alerting:'warning',checkedAt:'2026-11-23T00:00:00Z'},
      {name:'Old',host:'old.example.com',port:8443,validTo:'2026-11-20T00:00:00.000Z',daysLeft:-3,level:'critical',trusted:false,alerting:'odd'},
      {name:'Bad',host:'<b>',port:99999,level:'nonsense',daysLeft:'x'},{name:'NoHost'}]};
  const v=servicesView(raw);
  assert.deepEqual(v.certificates.map(c=>[c.name,c.host,c.port,c.daysLeft,c.level,c.alerting]),[['Gitea','git.example.com',443,9.5,'warning','warning'],['Old','old.example.com',8443,-3,'critical',null],['Bad','<b>',443,null,'pending',null]]);
  assert.equal(v.certificates[1].trusted,false);
  assert.equal(servicesView({services:[],incidents:[]}).certificates.length,0,'older Monitoring: none');
  assert.equal(JSON.stringify(publicStatusView(v)).includes('example.com'),false);
});
