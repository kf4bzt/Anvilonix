import test from 'node:test';
import assert from 'node:assert/strict';
import {runView,baselineRequest,notesRequest,runId} from '../lib/maintenanceRuns.js';
import {maintenanceMemory} from './fixtures/maintenance-runs.js';
const body={nodeId:'inst:web',includeInferred:false,confirmName:'web',requestId:'baseline-record-123456',note:'First\nSecond',preparation:{window:true,recovery:false,access:true}};
test('maintenance request validation projects only metadata and all explicit checks',()=>{
 const b=baselineRequest({...body,force:true,action:'stop'});assert.equal(b.action,undefined);assert.equal(b.force,undefined);assert.equal(b.note,'First\nSecond');for(const patch of [{nodeId:'service:app'},{includeInferred:'true'},{requestId:'bad'},{preparation:{}},{note:'x'.repeat(501)}])assert.throws(()=>baselineRequest({...body,...patch}));assert.throws(()=>runId('../other'));assert.throws(()=>notesRequest({}));
});
test('maintenance run projection keeps baseline, prep and state observations while omitting private bindings and UUIDs',async()=>{
 const m=maintenanceMemory(),raw=await m.request('/api/servers/lab/topology/maintenance-runs',{method:'POST',body:JSON.stringify(body)}),r=runView(raw);assert.equal(r.notes.preparation.window,true);assert.equal(r.notes.note,'First\nSecond');assert.equal(r.requestOutcome,'not-submitted');assert.ok(!JSON.stringify(r).includes('private-identity'));assert.ok(!JSON.stringify(r).includes('private-binding'));assert.equal(r.requestId,undefined);assert.equal(runView(raw,{summary:true}).workloads,undefined);
 raw.workloads=Array(301).fill(raw.workloads[0]);assert.throws(()=>runView(raw),/too large/);
});
