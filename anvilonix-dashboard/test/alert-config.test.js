import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
import {alertView,alertPatch} from '../lib/alertConfig.js';
const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t,handler,clock=Date.now){const dataDir=await mkdtemp(join(tmpdir(),'native-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));let role='admin';const calls=[];const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{if(path==='/api/me')return {username:'alice',role};calls.push({path,opts});if(handler){const r=await handler(path,opts);if(r!==undefined)return r;}if(path==='/api/servers')return [{id:'lab',name:'Lab',apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)}];if(path==='/api/alerts')return {active:[]};return [];}};const app=createApp({...base,dataDir},{clientFactory:()=>control,clock}),agent=request.agent(app);await app.locals.native.ready;await agent.post('/api/auth/login').send({username:'alice',password:'private'}).expect(200);return {agent,app,calls,dataDir,role:v=>{role=v;}};}
async function finished(agent){for(let n=0;n<100;n++){const r=await agent.get('/api/workspace/operations').expect(200);if(r.body[0]&&!['running','queued'].includes(r.body[0].status))return r.body[0];await new Promise(r=>setTimeout(r,10));}assert.fail('Operation did not finish');}

import {alertRulesUI} from '../public/workspace/alert-rules-ui.js';
const stored={config:{rules:{storagePressure:{enabled:true,thresholdPct:85},gitopsStaleDrift:{enabled:true,thresholdHours:24},backupFailed:{enabled:true}},webhook:{url:'https://hooks.slack.test/services/T000/B000/SECRETTOKEN',flavor:'slack',authHeader:'X-Token'},digest:{enabled:false,intervalHours:24}},digestState:{lastOk:true}};
function mock({data=stored,writes=[]}={}){return async(p,o)=>{if(p==='/api/alert-config'){if(o.method==='PUT'){writes.push(JSON.parse(o.body));return {ok:true};}return data;}};}
const url='/api/workspace/alert-config';
integration('alert view fills every known rule and never exposes the webhook URL path or token',async t=>{
  const {agent}=await setup(t,mock()),r=await agent.get(url).expect(200),text=JSON.stringify(r.body);
  assert.equal(Object.keys(r.body.rules).length,16);assert.equal(r.body.rules.storagePressure.thresholdPct,85);assert.equal(r.body.rules.instanceDown.enabled,true);
  assert.deepEqual(r.body.webhook,{host:'hooks.slack.test',flavor:'slack',authHeader:'X-Token',minSeverity:'info'});assert.ok(!text.includes('SECRETTOKEN')&&!text.includes('services/T000'));
});
integration('alert save validates values, sends only the submitted rules and digest, and ignores webhook fields',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  for(const bad of [{rules:{nope:{enabled:true}}},{rules:{storagePressure:{enabled:true,thresholdPct:0}}},{rules:{storagePressure:{enabled:true,thresholdPct:101}}},{rules:{storagePressure:{enabled:true,thresholdPct:'90'}}},{rules:{storagePressure:{enabled:'yes',thresholdPct:90}}},{rules:{gitopsStaleDrift:{enabled:true,thresholdHours:0}}},{digest:{enabled:true,intervalHours:500}},{digest:{enabled:1,intervalHours:24}},{},{rules:{}}])await agent.put(url).send(bad).expect(400);
  assert.equal(writes.length,0);
  await agent.put(url).send({webhook:{url:'https://evil.test'},rules:{storagePressure:{enabled:false,thresholdPct:90},gitopsStaleDrift:{enabled:true,thresholdHours:48}},digest:{enabled:true,intervalHours:12}}).expect(200);
  assert.deepEqual(writes[0],{rules:{storagePressure:{enabled:false,thresholdPct:90},gitopsStaleDrift:{enabled:true,thresholdHours:48}},digest:{enabled:true,intervalHours:12}});
});
integration('alert settings need an administrator and a readable Control configuration',async t=>{
  const x=await setup(t,mock({data:{}}));await x.agent.get(url).expect(503);const y=await setup(t,mock());y.role('viewer');await y.agent.get(url).expect(403);
});
test('alert rules view escapes values, shows the webhook host only and offers editing',()=>{
  const ui=alertRulesUI({api:async()=>({}),heading:(a,b,c)=>`<h>${c}</h>`,panel:(a,b,c)=>c,empty:()=>'EMPTY',source:()=>'',rerender(){},notify(){}});
  assert.match(ui.render(),/EMPTY/);
  return (async()=>{const ui2=alertRulesUI({api:async()=>({rules:{'<b>x':{enabled:false,thresholdPct:50,thresholdHours:null}},webhook:{host:'hooks.test',flavor:'slack',authHeader:'X-Token'},digest:{enabled:true,intervalHours:6}}),heading:(a,b,c)=>`<h>${c}</h>`,panel:(a,b,c)=>c,empty:()=>'EMPTY',source:()=>'',rerender(){},notify(){}});await ui2.load();const html=ui2.render();
    assert.match(html,/&lt;b&gt;x/);assert.doesNotMatch(html,/<b>x/);assert.match(html,/hooks\.test \(Slack, everything, auth header X-Token\)/);assert.match(html,/Every 6 hours/);assert.match(html,/data-alert-edit/);})();
});

function hookMock({webhook=stored.config.webhook,writes=[],testFails=false}={}){return async(p,o)=>{
  if(p==='/api/alert-config'){if(o.method==='PUT'){writes.push(JSON.parse(o.body));return {ok:true};}return {config:{...stored.config,webhook},digestState:null};}
  if(p==='/api/alert-config/test'){if(testFails)throw Object.assign(new Error('x'),{status:502,upstreamMessage:'webhook responded 404'});writes.push('test');return {ok:true};}
};}
integration('webhook changes need the typed host, safe values and never send an old secret to a new host',async t=>{
  const writes=[],{agent}=await setup(t,hookMock({writes})),put=b=>agent.put(url+'/webhook').send(b);
  for(const bad of [{url:'ftp://x.test/h',confirmHost:'x.test'},{url:'https://u:p@x.test/h',confirmHost:'x.test'},{url:'https://x.test/h#f',confirmHost:'x.test'},{url:'nope',confirmHost:'nope'},{flavor:'teams',confirmHost:'hooks.slack.test'},{authHeader:'Host',confirmHost:'hooks.slack.test'},{authHeader:'X Bad',confirmHost:'hooks.slack.test'},{minSeverity:'loud',confirmHost:'hooks.slack.test'},{url:'https://ntfy.test/',flavor:'ntfy',confirmHost:'ntfy.test'},{secret:'a\nb',authHeader:'X-Token',confirmHost:'hooks.slack.test'},{secret:'ok',authHeader:'',confirmHost:'hooks.slack.test'},{confirmHost:'wrong.test'}])await put(bad).expect(400);
  assert.equal(writes.length,0);
  await put({flavor:'slack',confirmHost:'hooks.slack.test'}).expect(200);assert.deepEqual(writes,[{webhook:{url:'https://hooks.slack.test/services/T000/B000/SECRETTOKEN',flavor:'slack',minSeverity:'info',authHeader:'X-Token'}}]);
  writes.length=0;let r=await put({url:'http://other.test/h',flavor:'generic',authHeader:'X-Token',confirmHost:'other.test'}).expect(200);
  assert.deepEqual(writes,[{webhook:null},{webhook:{url:'http://other.test/h',flavor:'generic',minSeverity:'info',authHeader:'X-Token'}}]);assert.equal(r.body.warnings.length,2);
  writes.length=0;await put({url:'https://other.test/h',authHeader:'X-Token',secret:'new-token',confirmHost:'other.test'}).expect(200);
  assert.deepEqual(writes,[{webhook:{url:'https://other.test/h',flavor:'slack',minSeverity:'info',authHeader:'X-Token',secret:{token:'new-token'}}}]);
});
integration('a first webhook needs a URL, and removal needs the exact host',async t=>{
  const writes=[],a=await setup(t,hookMock({webhook:null,writes}));
  await a.agent.put(url+'/webhook').send({flavor:'generic',confirmHost:'x.test'}).expect(400);await a.agent.put(url+'/webhook').send({url:'https://x.test/h',confirmHost:'x.test'}).expect(200);assert.equal(writes.length,1);
  await a.agent.delete(url+'/webhook').send({confirmHost:'x.test'}).expect(404);
  writes.length=0;const b=await setup(t,hookMock({writes}));await b.agent.delete(url+'/webhook').send({confirmHost:'wrong'}).expect(400);await b.agent.delete(url+'/webhook').send({confirmHost:'hooks.slack.test'}).expect(200);assert.deepEqual(writes,[{webhook:null}]);
});
integration('webhook test reports delivery and curated failures',async t=>{
  const writes=[],ok=await setup(t,hookMock({writes}));await ok.agent.post(url+'/webhook/test').send({}).expect(200);assert.deepEqual(writes,['test']);
  const bad=await setup(t,hookMock({testFails:true})),r=await bad.agent.post(url+'/webhook/test').send({}).expect(502);assert.match(r.body.error,/webhook responded 404/);
  bad.role('viewer');await bad.agent.post(url+'/webhook/test').send({}).expect(403);
});

integration('ntfy with a topic and a minimum severity is saved and shown',async t=>{
  const writes=[],{agent}=await setup(t,hookMock({webhook:null,writes}));
  await agent.put(url+'/webhook').send({url:'https://ntfy.test/lab-alerts',flavor:'ntfy',minSeverity:'warning',authHeader:'Authorization',secret:'Bearer tk_abc',confirmHost:'ntfy.test'}).expect(200);
  assert.deepEqual(writes,[{webhook:{url:'https://ntfy.test/lab-alerts',flavor:'ntfy',minSeverity:'warning',authHeader:'Authorization',secret:{token:'Bearer tk_abc'}}}]);
});
test('the notifications panel offers ntfy and the minimum severity, and summarises both',async()=>{
  const ui=alertRulesUI({api:async()=>({rules:{},webhook:{host:'ntfy.sh',flavor:'ntfy',authHeader:'',minSeverity:'critical'},digest:{enabled:false,intervalHours:24}}),heading:(a,b,c)=>c,panel:(a,b,c)=>`${b}|${c}`,empty:()=>'',source:()=>'',rerender(){},notify(){}});
  await ui.load();const html=ui.render();
  assert.match(html,/ntfy\.sh \(ntfy, critical only\)/);assert.match(html,/Monitoring's service checks/);
});
integration('Monitoring rules: percent with minutes, and days, are validated and saved',async t=>{
  const writes=[],{agent}=await setup(t,hookMock({writes}));
  for(const bad of [{instanceCpuSustained:{enabled:true,thresholdPct:90,thresholdMinutes:0}},{instanceCpuSustained:{enabled:true,thresholdPct:90,thresholdMinutes:1441}},{instanceMemorySustained:{enabled:true,thresholdPct:95}},{capacityForecast:{enabled:true,thresholdDays:366}}])await agent.put(url).send({rules:bad}).expect(400);
  await agent.put(url).send({rules:{instanceCpuSustained:{enabled:true,thresholdPct:80,thresholdMinutes:5},capacityForecast:{enabled:false,thresholdDays:30}}}).expect(200);
  assert.deepEqual(writes.at(-1),{rules:{instanceCpuSustained:{enabled:true,thresholdPct:80,thresholdMinutes:5},capacityForecast:{enabled:false,thresholdDays:30}}});
});
test('rules show readable names and their time unit',async()=>{
  const ui=alertRulesUI({api:async()=>({rules:{capacityForecast:{enabled:true,thresholdPct:null,thresholdDays:14},instanceCpuSustained:{enabled:true,thresholdPct:90,thresholdMinutes:15}},webhook:null,digest:{enabled:false,intervalHours:24}}),heading:(a,b,c)=>c,panel:(a,b,c)=>c,empty:()=>'',source:()=>'',rerender(){},notify(){}});
  await ui.load();const html=ui.render();
  assert.match(html,/Disk or pool forecast to fill \(Monitoring\)<\/td>.*?<td>14 days<\/td>/);assert.match(html,/Instance CPU sustained \(Monitoring\)<\/td>.*?90%<\/td><td>15 min<\/td>/);
});
integration('the certificate expiry rule is saved with its days',async t=>{
  const writes=[],{agent}=await setup(t,mock({writes}));
  await agent.put(url).send({rules:{certificateExpiry:{enabled:true,thresholdDays:0}}}).expect(400);
  await agent.put(url).send({rules:{certificateExpiry:{enabled:true,thresholdDays:21}}}).expect(200);
  assert.deepEqual(writes.at(-1).rules.certificateExpiry,{enabled:true,thresholdDays:21});
});
test('a rule an older Control does not report yet is shown with Control\'s default threshold, and saves',()=>{
  const v=alertView({config:{rules:{storagePressure:{enabled:false,thresholdPct:70}},webhook:null}});
  assert.deepEqual([v.rules.storagePressure.enabled,v.rules.storagePressure.thresholdPct],[false,70]);
  assert.equal(v.rules.backupSizeLimit.thresholdPct,80);assert.equal(v.rules.certificateExpiry.thresholdDays,14);assert.equal(v.rules.instanceCpuSustained.thresholdMinutes,15);
  assert.deepEqual(alertPatch({rules:{backupSizeLimit:{enabled:true,thresholdPct:v.rules.backupSizeLimit.thresholdPct}}},{}).rules.backupSizeLimit,{enabled:true,thresholdPct:80});
});
