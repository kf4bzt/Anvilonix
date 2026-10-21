import test from 'node:test';
import assert from 'node:assert/strict';
import {instanceChoices,validateInstanceCreate} from '../lib/instanceCreate.js';
const basic=p=>p.endsWith('/resources')?{profiles:[{name:'default'}],networks:[],pools:[{name:'data',status:'Created'}]}:p.endsWith('/cluster')?{members:[]}:[];
test('cold catalog transient failure retries only the read and returns compatible remote images',async()=>{
 let reads=0;const calls=[];
 const result=await instanceChoices({request:async(p,o)=>{calls.push({p,o});if(p.endsWith('/images/remote')){reads++;if(reads===1)throw Object.assign(Error('upstream failed'),{status:500});return [{alias:'debian/13/cloud',container:true,vm:true}];}return basic(p);}},'lab');
 assert.equal(reads,2);assert.equal(result.remote.length,1);assert.equal(result.warnings.length,0);assert.ok(calls.every(c=>!c.o.method));assert.deepEqual(calls.filter(c=>c.p.endsWith('/images/remote')).map(c=>c.o.timeoutMs),[12000,12000]);
});
test('persistent catalog failure stays explicit after two attempts and does not select a local substitute',async()=>{
 let reads=0;const result=await instanceChoices({request:async p=>{if(p.endsWith('/images/remote')){reads++;throw Error('private network failure');}if(p.endsWith('/images/local'))return [{fingerprint:'a'.repeat(64),type:'container',alias:'cached'}];return basic(p);}},'lab');
 assert.equal(reads,2);assert.equal(result.local.length,1);assert.deepEqual(result.remote,[]);assert.match(result.warnings.join(' '),/Retry the image catalog/);assert.ok(!JSON.stringify(result).includes('private'));
 assert.throws(()=>validateInstanceCreate({name:'test',type:'container',cpu:1,memory:'1GiB',disk:'8GiB',profiles:['default'],pool:'data',imageSource:'remote',image:'debian/13/cloud',start:false},result),/compatible/);
});
test('catalog authorization and invalid client requests are never retried',async()=>{
 for(const status of [401,403,404]){let reads=0;const result=await instanceChoices({request:async p=>{if(p.endsWith('/images/remote')){reads++;throw Object.assign(Error('failed'),{status});}return basic(p);}},'lab');assert.equal(reads,1);assert.equal(result.remote.length,0);}
});
