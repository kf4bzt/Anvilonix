import test from 'node:test';
import assert from 'node:assert/strict';
import {confidenceView,healthView,recommendationStates,createInsightsReader} from '../lib/insights.js';
import {renderInsights} from '../public/workspace/insights-ui.js';
const confidence=()=>({infrastructure:{score:80,label:'Good',workloadCount:1,categories:{state:100,recovery:50},recommendations:[{id:'web:recovery',workload:'web',category:'Recovery',signal:'recovery',title:'Create a recovery point',text:'Protect web',reason:'No recent snapshot',priority:'high',potentialGain:5,estimatedMinutes:2}],evaluatedAt:'2026-11-16T12:00:00Z',secret:'private'},workloads:[{name:'web',config:{secret:'private'},confidence:{coverage:75,factors:[{key:'state',available:true},{key:'recovery',available:false}]}}]});
const health=()=>({cpuThreads:8,memoryUsed:1024**3,memoryTotal:8*1024**3,version:'6.20',config:{secret:'private'},pools:[{name:'default',driver:'btrfs',status:'Created',used:1024,total:100000,source:'/private/device'}]});
function session(handler){return {control:{request:async(path,opts)=>path==='/api/servers'?[{id:'lab',name:'Lab',apiUrl:'https://private',fingerprint:'secret-pin'}]:handler(path,opts)}};}
test('confidence projects eight signals, missing coverage and safe recommendations without guest config',()=>{
 const r=confidenceView(confidence());assert.equal(r.recommendations[0].id,'web:Recovery');assert.equal(r.score,80);assert.equal(r.coverage,75);assert.equal(r.signals.length,8);assert.equal(r.signals.find(s=>s.key==='recovery').availableCount,0);assert.ok(!JSON.stringify(r).includes('private'));
 const h=healthView(health());assert.ok(!JSON.stringify(h).includes('private'));assert.equal(h.cpuThreads,8);
});
test('empty workloads have no confidence score and invalid upstream values are rejected',()=>{
 const raw=confidence();raw.workloads=[];raw.infrastructure.workloadCount=0;raw.infrastructure.score=0;assert.equal(confidenceView(raw).score,null);assert.equal(confidenceView(raw).coverage,null);
 for(const v of [null,{},[]])assert.throws(()=>confidenceView(v));raw.infrastructure.score=101;assert.throws(()=>confidenceView(raw));assert.throws(()=>healthView({pools:[]}));
});
test('recommendation preferences omit notes and normalize only recognized statuses',()=>{
 assert.deepEqual(recommendationStates({'web:Recovery':{status:'dismissed',note:'secret note',updatedAt:'invalid'}}),{'web:Recovery':{status:'dismissed',updatedAt:null}});assert.throws(()=>recommendationStates([]));
});
test('read sources fail independently and all-unavailable never becomes an all-clear',async()=>{
 const reader=createInsightsReader(),s=session(async p=>{if(p.endsWith('/health'))return health();throw Error('private upstream error');});
 const r=await reader.get(s,'lab');assert.equal(r.confidence.status,'unavailable');assert.equal(r.health.status,'connected');assert.equal(r.recommendations.status,'unavailable');assert.ok(!JSON.stringify(r).includes('private'));assert.match(renderInsights(r),/Confidence unavailable/);assert.match(renderInsights(r),/disabled/);
});
test('session cache coalesces concurrent reads, refreshes after TTL and invalidates after a write',async()=>{
 let now=1,calls=0;const reader=createInsightsReader({clock:()=>now}),s=session(async p=>{calls++;return p.endsWith('/confidence')?confidence():p.endsWith('/health')?health():{};});
 const [a,b]=await Promise.all([reader.get(s,'lab'),reader.get(s,'lab')]);assert.deepEqual(a,b);assert.equal(calls,3);await reader.get(s,'lab');assert.equal(calls,3);now+=60001;await reader.get(s,'lab');assert.equal(calls,6);reader.invalidate(s,'lab');await reader.get(s,'lab');assert.equal(calls,9);await reader.get(s,'lab',{force:true});assert.equal(calls,12);
 const stranger=session(s.control.request);await reader.get(stranger,'lab');assert.equal(calls,15);
});
test('connection identity changes invalidate cached data and removed connections fail',async()=>{
 let target={id:'lab',name:'Lab',apiUrl:'https://one',fingerprint:'pin'},calls=0;const reader=createInsightsReader(),s={control:{request:async p=>{if(p==='/api/servers')return target?[target]:[];calls++;return p.endsWith('/confidence')?confidence():p.endsWith('/health')?health():{};}}};
 await reader.get(s,'lab');target={...target,apiUrl:'https://two'};await reader.get(s,'lab');assert.equal(calls,6);target=null;await assert.rejects(reader.get(s,'lab'),/not found/);
});
test('rendered advice escapes upstream text and keeps dismissal separate from repair',()=>{
 const c=confidenceView(confidence());c.recommendations[0].title='<script>bad()</script>';
 const data={confidence:{status:'connected',data:c},health:{status:'connected',data:healthView(health())},recommendations:{status:'connected',data:{'web:Recovery':{status:'dismissed'}}}};
 assert.ok(!renderInsights(data).includes('data-insight-key'));const html=renderInsights(data,{showHidden:true});assert.match(html,/&lt;script&gt;/);assert.ok(!html.includes('<script>'));assert.match(html,/Reopen/);assert.match(html,/your own visibility preference/);assert.match(html,/Signal coverage: 75%/);
});
