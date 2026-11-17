import test from 'node:test';
import assert from 'node:assert/strict';
import {serviceValue,serviceChange,serviceChoices} from '../lib/topologyServices.js';
import {topologyFixture} from './fixtures/topology.js';
import {declarationMemory} from './fixtures/declarations.js';
const inventory={revision:'a'.repeat(64),services:[{id:'app',label:'App',url:'',dependsOn:['inst:missing']},{id:'consumer',label:'Consumer',url:'',dependsOn:['service:app']}],choices:[{id:'inst:web',label:'web',known:true},{id:'service:app',known:true},{id:'service:consumer',known:true}]};
test('declaration values enforce label, URL and dependency constraints',()=>{
 assert.deepEqual(serviceValue({label:' App ',url:'https://example.test',dependsOn:['inst:web','inst:web']}),{label:'App',url:'https://example.test/',dependsOn:['inst:web']});
 for(const patch of [{label:''},{label:'x\ny'},{url:'https://user:password@example.test'},{url:'https://example.test/?token=private'},{url:'javascript:alert(1)'},{dependsOn:[]},{dependsOn:['bad:x']},{dependsOn:['inst:x\n']}])assert.throws(()=>serviceValue({label:'App',url:'',dependsOn:['inst:web'],...patch}));
});
test('declaration reviews preserve unresolved references, reject stale and self edits and identify incoming references',()=>{
 const input={action:'update',id:'app',revision:inventory.revision,label:'Updated',url:'',dependsOn:['inst:missing']};const p=serviceChange(input,inventory);assert.ok(p.warnings.some(w=>w.includes('unconfirmed')));assert.equal(p.incoming[0].label,'Consumer');
 assert.throws(()=>serviceChange({...input,dependsOn:['inst:unknown']},inventory));assert.throws(()=>serviceChange({...input,dependsOn:['service:app']},inventory));assert.throws(()=>serviceChange({...input,revision:'b'.repeat(64)},inventory),e=>e.statusCode===409);
 const d=serviceChange({action:'delete',id:'app',revision:inventory.revision},inventory);assert.equal(d.after,null);assert.ok(d.warnings.some(w=>w.includes('unresolved')));
});
test('declaration choices require updated Control and consistent service inventory',async()=>{
 await assert.rejects(serviceChoices({request:async()=>{throw Object.assign(Error('missing'),{status:404});}},'lab'),/Update Incus Control/);
 const memory=declarationMemory();let reads=0;await assert.rejects(serviceChoices({request:async(p,o)=>{if(p.endsWith('/topology/services')){if(++reads===2)memory.change();return memory.request(p,o);}if(p.endsWith('/alert-context'))return{status:'unavailable',items:[]};const s=topologyFixture();s.services=memory.rows();return s;}},'lab'),/changed while loading/);
});
test('declaration operation history identifies the reviewed label without exposing raw payloads',async()=>{
 const {operationDetail,operationHistory}=await import('../lib/operationDiagnostics.js');const job={id:'one',kind:'create-topology-service',status:'needs-attention',intent:{declarationLabel:'Database',url:'do-not-expose',dependsOn:['inst:private']}};
 const detail=operationDetail(job,[]);assert.equal(detail.declarationLabel,'Database');assert.ok(!JSON.stringify(detail).includes('do-not-expose'));assert.ok(!JSON.stringify(detail).includes('inst:private'));assert.equal(operationHistory([job],{query:'database'}).total,1);
});
