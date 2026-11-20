import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {integration} from './_integration.js';
import {historyRequest,historyView} from '../lib/history.js';
import {formatValue,niceMax,segments,layout,chartSvg,nearest,timeLabel} from '../public/workspace/history-chart.js';
import {createApp} from '../app.js';

const now=Date.parse('2026-11-20T12:00:00Z'),MIN=60000;

test('history requests name one resource and a known range; ids are opaque and encoded',()=>{
  const r=historyRequest({kind:'workload',id:'["s","default","web"]',range:'7d'});
  assert.deepEqual(r.keys,['workload:["s","default","web"]:cpu','workload:["s","default","web"]:memory']);
  assert.equal(r.path,`/api/history?range=7d&series=${encodeURIComponent(r.keys[0])}&series=${encodeURIComponent(r.keys[1])}`);
  assert.equal(historyRequest({kind:'pool',id:'p'}).range,'24h');
  assert.deepEqual(historyRequest({kind:'pool',id:'p'}).keys,['pool:p:used']);
  for(const bad of [{kind:'disk',id:'x'},{kind:'node',id:''},{kind:'node',id:'a\nb'},{kind:'node',id:'x'.repeat(501)},{kind:'node',id:'x',range:'1y'},{kind:'node',id:['a']}])assert.throws(()=>historyRequest(bad),e=>e.statusCode===400);
});

test('history view keeps only well-formed points and known units',()=>{
  const r=historyRequest({kind:'node',id:'n',range:'1h'});
  const v=historyView({generatedAt:'2026-11-20T12:00:00Z',series:{'node:n:cpu':{unit:'percent',step:MIN,points:[[now,1,2],[now+MIN,'x',2],[now+2*MIN,-1,1],[now+3*MIN,3,4]]},'node:n:memory':{unit:'bogus',step:-1,points:'nope'},'node:other:cpu':{points:[[1,1,1]]}}},r);
  assert.deepEqual(v.metrics.cpu,{unit:'percent',step:MIN,points:[[now,1,2],[now+3*MIN,3,4]]});
  assert.deepEqual(v.metrics.memory,{unit:null,step:null,points:[]});
  assert.equal(Object.keys(v.metrics).length,2);
  assert.throws(()=>historyView(null,r),e=>e.statusCode===502);
});

test('chart helpers: values, axis, gaps, geometry and hover',()=>{
  assert.equal(formatValue(42.4,'percent'),'42%');assert.equal(formatValue(4.25,'percent'),'4.3%');
  assert.equal(formatValue(0.25,'cores'),'0.25 cores');assert.equal(formatValue(0.001,'cores'),'<0.01 cores');
  assert.equal(formatValue(512,'MiB'),'512 MiB');assert.equal(formatValue(2048,'MiB'),'2.0 GiB');assert.equal(formatValue(null,'MiB'),'—');assert.equal(formatValue(0,'percent'),'0%');
  assert.equal(timeLabel(0,'24h'),'24 h ago');assert.equal(timeLabel(0.5,'1h'),'30 min ago');assert.equal(timeLabel(1,'30d'),'now');assert.match(timeLabel(0,'7d',now-7*86400000,7*86400000),/Nov/);
  assert.equal(niceMax(0),1);assert.equal(niceMax(3.2),5);assert.equal(niceMax(0.13),0.2);assert.equal(niceMax(700),1000);
  const pts=[[now-10*MIN,1,1],[now-9*MIN,2,2],[now-3*MIN,3,3],[now-2*MIN,4,4]];
  assert.deepEqual(segments(pts,MIN).map(s=>s.length),[2,2]);
  const data={unit:'percent',step:MIN,points:pts},g=layout(data,'1h',now);
  assert.equal(g.yMax,100);assert.ok(g.x(now-2*MIN)>g.x(now-10*MIN));assert.ok(g.y(100)<g.y(0));
  assert.equal(layout({unit:'MiB',step:MIN,points:[[now,100,900]]},'1h',now).yMax,1000);
  const svg=chartSvg('cpu',data,'1h',now);
  assert.equal((svg.match(/M/g)||[]).length>=4,true); // two segments in each of line, peak and area
  assert.match(svg,/aria-label="CPU, last hour: average 2\.5%, peak 4\.0%"/);
  assert.ok(!svg.includes('style='));
  assert.deepEqual(nearest(pts,data,'1h',now,1),pts[3]);
  assert.deepEqual(nearest(pts,data,'1h',now,0),pts[0]);
});

integration('the history route proxies Monitoring for any signed-in role, and explains a missing or old Monitoring',async()=>{
  const seen=[];let monitoringMode='ok';
  const monitoring={request:async p=>{seen.push(p);if(monitoringMode==='old')throw Object.assign(new Error('Not found'),{status:404});if(monitoringMode==='down')throw new Error('ECONNREFUSED');return {generatedAt:'x',series:{'pool:p:used':{unit:'percent',step:MIN,points:[[now,5,6]]}}};}};
  const control={login:async()=>({username:'val',role:'viewer'}),request:async p=>p==='/api/me'?{username:'val',role:'viewer'}:[]};
  const make=withMonitoring=>createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control',...(withMonitoring?{monitoringUrl:'https://monitor',monitorUsername:'u',monitorPassword:'p'}:{}),apps:{}},{clock:()=>now,clientFactory:url=>url.includes('monitor')?monitoring:control});
  const app=make(true),agent=request.agent(app);
  await agent.get('/api/monitoring/history?kind=pool&id=p').expect(401);
  await agent.post('/api/auth/login').send({username:'val',password:'pw'}).expect(200);
  const ok=await agent.get('/api/monitoring/history?kind=pool&id=p&range=30d').expect(200);
  assert.deepEqual(ok.body.metrics.used.points,[[now,5,6]]);
  assert.equal(seen[0],'/api/history?range=30d&series=pool%3Ap%3Aused');
  await agent.get('/api/monitoring/history?kind=pool&id=p&range=forever').expect(400);
  monitoringMode='old';assert.match((await agent.get('/api/monitoring/history?kind=pool&id=p').expect(409)).body.error,/Update Anvilonix Monitoring/);
  monitoringMode='down';await agent.get('/api/monitoring/history?kind=pool&id=p').expect(502);
  const bare=request.agent(make(false));await bare.post('/api/auth/login').send({username:'val',password:'pw'}).expect(200);
  assert.match((await bare.get('/api/monitoring/history?kind=pool&id=p').expect(503)).body.error,/Add Anvilonix Monitoring/);
});
