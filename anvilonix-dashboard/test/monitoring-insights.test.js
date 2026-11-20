import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import {integration} from './_integration.js';
import {insightsView} from '../lib/monitoringInsights.js';
import {fullIn} from '../public/workspace/monitoring-insights-ui.js';
import {createApp} from '../app.js';

const web={id:'w',name:'web',project:'default',node:'a',serverId:'lab',serverName:'Lab',secret:'x'};
test('insights keep known kinds and only values the resources form accepts',()=>{
  const v=insightsView({generatedAt:'t',rulesSource:'control',forecasts:[{kind:'pool',id:'p',name:'default',current:80,perDay:3,daysToFull:6.7,enoughHistory:true},{kind:'volume',id:'z'}],
    rightsizing:[{...web,resource:'memory',direction:'down',current:'8GiB',suggested:'1536MiB',reason:'r'},{...web,resource:'memory',direction:'down',suggested:'1.5GB; rm -rf'},{...web,resource:'cpu',direction:'up',current:'2',suggested:'3'},{...web,resource:'disk',direction:'up',suggested:'1'}],
    active:[{key:'k',rule:'instance-cpu-sustained',severity:'warning',title:'t',message:'m',ref:web},{key:'x',rule:'other'}]});
  assert.deepEqual(v.forecasts.map(f=>f.id),['p']);
  assert.deepEqual(v.rightsizing.map(r=>[r.resource,r.suggested]),[['memory','1536MiB'],['cpu','3']]);
  assert.equal(JSON.stringify(v).includes('secret'),false);
  assert.equal(v.active.length,1);assert.equal(v.active[0].ref.serverId,'lab');
  assert.equal(insightsView({forecasts:[],rulesSource:'weird'}).rulesSource,'unavailable');
  assert.throws(()=>insightsView({}),e=>e.statusCode===502);
  assert.equal(fullIn({enoughHistory:false}),'Needs a day of history');assert.equal(fullIn({enoughHistory:true,daysToFull:null}),'Not growing');
  assert.equal(fullIn({enoughHistory:true,daysToFull:0.4}),'Within a day');assert.equal(fullIn({enoughHistory:true,daysToFull:6.7}),'About 7 days');
});

integration('the insights route proxies Monitoring for any signed-in role and explains an old Monitoring',async()=>{
  let mode='ok';
  const monitoring={request:async p=>{assert.equal(p,'/api/insights');if(mode==='old')throw Object.assign(new Error('nf'),{status:404});return {forecasts:[],rightsizing:[],active:[],rulesSource:'control'};}};
  const control={login:async()=>({username:'val',role:'viewer'}),request:async p=>p==='/api/me'?{username:'val',role:'viewer'}:[]};
  const agent=request.agent(createApp({sessionSecret:'s'.repeat(48),controlUrl:'https://control',monitoringUrl:'https://monitor',monitorUsername:'u',monitorPassword:'p',apps:{}},{clientFactory:url=>url.includes('monitor')?monitoring:control}));
  await agent.get('/api/monitoring/insights').expect(401);
  await agent.post('/api/auth/login').send({username:'val',password:'pw'}).expect(200);
  assert.equal((await agent.get('/api/monitoring/insights').expect(200)).body.rulesSource,'control');
  mode='old';assert.match((await agent.get('/api/monitoring/insights').expect(409)).body.error,/0\.4\.0/);
});
