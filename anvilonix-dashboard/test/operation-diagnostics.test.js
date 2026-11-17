import test from 'node:test';
import assert from 'node:assert/strict';
import {operationFailure,operationHistory,operationDetail,observeSnapshot} from '../lib/operationDiagnostics.js';
import {renderOperationDetail,renderOperationHistory,renderSnapshotObservation} from '../public/workspace/operation-ui.js';
const registry=[{id:'lab',name:'Lab',apiUrl:'https://private.invalid',fingerprint:'private-pin'}];
const job=()=>({id:'snapshot-job',kind:'create-snapshot',serverId:'lab',instanceName:'web',username:'alice',status:'needs-attention',message:'Completion could not be confirmed.',deployedAt:'2026-11-17T12:00:00Z',startedAt:'2026-11-17T12:00:01Z',finishedAt:'2026-11-17T12:00:05Z',connection:{apiUrl:registry[0].apiUrl,fingerprint:registry[0].fingerprint},intent:{snapshotName:'manual-check',expectedUuid:'original'},requestId:'private-request',digest:'private-digest'});
function requestFixture({uuid='original',rows=[{name:'manual-check',createdAt:'2026-11-17T12:00:03Z',expiresAt:null,stateful:false}]}={}){const calls=[];return {calls,request:async(path,options)=>{calls.push({path,options});return path.endsWith('/snapshots')?{snapshots:rows}:{name:'web',config:{'volatile.uuid':uuid,'cloud-init.user-data':'private-cloud-init'}};}};}
test('history filters, paginates and excludes raw bindings, request digests and intent',()=>{
 const jobs=Array.from({length:30},(_,n)=>({...job(),id:'job-'+n,instanceName:n<2?'npm-proxy01':'other',status:n<2?'needs-attention':'succeeded'}));
 const all=operationHistory(jobs);assert.equal(all.items.length,25);assert.equal(all.total,30);assert.equal(all.hasNext,true);assert.equal(operationHistory(jobs,{page:'1'}).items.length,5);
 assert.equal(operationHistory(jobs,{query:'NPM-PROXY01',status:'needs-attention'}).total,2);assert.ok(!JSON.stringify(all).includes('private'));assert.ok(!JSON.stringify(all).includes('expectedUuid'));
 for(const filter of [{status:'invalid'},{page:'-1'},{page:['1']},{query:'x'.repeat(129)}])assert.throws(()=>operationHistory(jobs,filter));
});
test('safe failure codes do not copy exception payloads',()=>{
 assert.deepEqual(operationFailure({upstreamStatus:404,statusCode:409,message:'private-token'}),{category:'not-found',httpStatus:404});assert.deepEqual(operationFailure({name:'TimeoutError'}),{category:'timeout',httpStatus:null});assert.equal(operationFailure({status:503,body:'private'}).category,'upstream');assert.ok(!JSON.stringify(operationFailure({status:500,message:'private-token'})).includes('private'));
});
test('older records and changed bindings do not claim live verification capability',()=>{
 const older=job();delete older.intent;assert.equal(operationDetail(older,registry).canInspectSnapshot,false);const changed=job();changed.connection.fingerprint='changed';assert.equal(operationDetail(changed,registry).connectionState,'changed');assert.equal(operationDetail(changed,registry).canInspectSnapshot,false);
 const detail=operationDetail(job(),registry);assert.equal(detail.canInspectSnapshot,true);assert.ok(!JSON.stringify(detail).includes('private'));
});
test('present and absent snapshots are observations and never update the job',async()=>{
 for(const rows of [[{name:'web/manual-check',createdAt:'2026-11-17T12:00:03Z',stateful:false}],[]]){
  const original=job(),before=structuredClone(original),fixture=requestFixture({rows});const r=await observeSnapshot(original,{registry,request:fixture.request});assert.equal(r.state,rows.length?'snapshot-present':'snapshot-not-found');assert.match(r.message,/historical status is unchanged/);assert.deepEqual(original,before);assert.equal(fixture.calls.length,3);assert.ok(fixture.calls.every(c=>!c.options.method));assert.ok(!JSON.stringify(r).includes('private'));
 }
});
test('replacement, connection changes, missing intent and active jobs avoid unsafe attribution',async()=>{
 const fixture=requestFixture({uuid:'replacement'});assert.equal((await observeSnapshot(job(),{registry,request:fixture.request})).state,'instance-replaced');assert.equal(fixture.calls.length,1);
 for(const mutate of [j=>{delete j.intent;},j=>{j.connection.fingerprint='changed';},j=>{j.status='running';}]){const current=job();mutate(current);let reads=0;const r=await observeSnapshot(current,{registry,request:async()=>{reads++;}});assert.ok(['unsupported','connection-changed','active'].includes(r.state));assert.equal(reads,0);}
});
test('replacement during a read, ambiguous names and failures remain unconfirmed',async()=>{
 let n=0;const r=await observeSnapshot(job(),{registry,request:async p=>p.endsWith('/snapshots')?{snapshots:[]}:{name:'web',config:{'volatile.uuid':++n===1?'original':'replacement'}}});assert.equal(r.state,'instance-replaced');
 const duplicate=requestFixture({rows:[{name:'manual-check'},{name:'web/manual-check'}]});assert.equal((await observeSnapshot(job(),{registry,request:duplicate.request})).state,'unavailable');
 const failed=await observeSnapshot(job(),{registry,request:async()=>{throw Error('private-token');}});assert.equal(failed.state,'unavailable');assert.ok(!JSON.stringify(failed).includes('private-token'));
});
test('diagnostic rendering escapes upstream messages and explains uncertain outcomes',()=>{
 const source=job();source.message='<script>private()</script>';const detail=operationDetail(source,registry);const html=renderOperationDetail(detail);assert.ok(!html.includes('<script>'));assert.match(html,/&lt;script&gt;/);assert.match(html,/not still running in a retry queue/);
 assert.match(renderOperationHistory(operationHistory([source])),/Details/);assert.match(renderSnapshotObservation({message:'<img onerror=bad()>',checkedAt:'2026-11-17T12:00:00Z'}),/&lt;img/);
});


test('recording snapshot intent does not opt uncertain snapshots into automatic success reconciliation',async()=>{
 const {reconcileJobs}=await import('../lib/reconcile.js'),original=job(),before=structuredClone(original);let reads=0;
 const changes=await reconcileJobs({jobs:[original],registry,now:Date.parse('2026-11-17T12:01:00Z'),request:async()=>{reads++;}});assert.deepEqual(changes,[]);assert.equal(reads,0);assert.deepEqual(original,before);
});
