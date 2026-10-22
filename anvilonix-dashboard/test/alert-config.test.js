import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../app.js';
const base={sessionSecret:'n'.repeat(48),controlUrl:'https://control.test',apps:{}};
async function setup(t,handler,clock=Date.now){const dataDir=await mkdtemp(join(tmpdir(),'native-test-'));t.after(()=>rm(dataDir,{recursive:true,force:true}));let role='admin';const calls=[];const control={login:async()=>({username:'alice',role}),request:async(path,opts={})=>{if(path==='/api/me')return {username:'alice',role};calls.push({path,opts});if(handler){const r=await handler(path,opts);if(r!==undefined)return r;}if(path==='/api/servers')return [{id:'lab',name:'Lab',apiUrl:'https://10.0.0.1:8443',fingerprint:'a'.repeat(64)}];if(path==='/api/alerts')return {active:[]};return [];}};const app=createApp({...base,dataDir},{clientFactory:()=>control,clock}),agent=request.agent(app);await app.locals.native.ready;await agent.post('/api/auth/login').send({username:'alice',password:'private'}).expect(200);return {agent,app,calls,dataDir,role:v=>{role=v;}};}
async function finished(agent){for(let n=0;n<100;n++){const r=await agent.get('/api/workspace/operations').expect(200);if(r.body[0]&&!['running','queued'].includes(r.body[0].status))return r.body[0];await new Promise(r=>setTimeout(r,10));}assert.fail('Operation did not finish');}

import {alertRulesUI} from '../public/workspace/alert-rules-ui.js';
const stored={config:{rules:{storagePressure:{enabled:true,thresholdPct:85},gitopsStaleDrift:{enabled:true,thresholdHours:24},backupFailed:{enabled:true}},webhook:{url:'https://hooks.slack.test/services/T000/B000/SECRETTOKEN',flavor:'slack',authHeader:'X-Token'},digest:{enabled:false,intervalHours:24}},digestState:{lastOk:true}};
function mock({data=stored,writes=[]}={}){return async(p,o)=>{if(p==='/api/alert-config'){if(o.method==='PUT'){writes.push(JSON.parse(o.body));return {ok:true};}return data;}};}
const url='/api/workspace/alert-config';
integration('alert view fills every known rule and never exposes the webhook URL path, token or auth header',async t=>{
  const {agent}=await setup(t,mock()),r=await agent.get(url).expect(200),text=JSON.stringify(r.body);
  assert.equal(Object.keys(r.body.rules).length,11);assert.equal(r.body.rules.storagePressure.thresholdPct,85);assert.equal(r.body.rules.instanceDown.enabled,true);
  assert.deepEqual(r.body.webhook,{host:'hooks.slack.test',flavor:'slack'});assert.ok(!text.includes('SECRETTOKEN')&&!text.includes('X-Token'));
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
  return (async()=>{const ui2=alertRulesUI({api:async()=>({rules:{'<b>x':{enabled:false,thresholdPct:50,thresholdHours:null}},webhook:{host:'hooks.test',flavor:'slack'},digest:{enabled:true,intervalHours:6}}),heading:(a,b,c)=>`<h>${c}</h>`,panel:(a,b,c)=>c,empty:()=>'EMPTY',source:()=>'',rerender(){},notify(){}});await ui2.load();const html=ui2.render();
    assert.match(html,/&lt;b&gt;x/);assert.doesNotMatch(html,/<b>x/);assert.match(html,/hooks\.test \(slack\)/);assert.match(html,/Every 6 hours/);assert.match(html,/data-alert-edit/);})();
});
