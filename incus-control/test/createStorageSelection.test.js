import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveCreateStorage} from '../lib/createStorageSelection.js';
import {buildCreateSpec} from '../lib/createInstanceSpec.js';
const client=(profiles,pool={status:'Created'})=>({getProfile:async n=>profiles[n],getStoragePool:async()=>pool});
test('disk size resolves renamed inherited root and never invents a default pool',async()=>{
 const c=client({default:{devices:{disk0:{type:'disk',path:'/',pool:'longhorn'}}}});
 const body={name:'vm',image:'rockylinux/10',disk:'20GiB'};
 const result=await resolveCreateStorage(c,body);
 const spec=buildCreateSpec({...body,pool:result.poolName},result);
 assert.equal(spec.devices.disk0.pool,'longhorn');assert.equal(spec.devices.disk0.size,'20GiB');assert.equal(spec.devices.root,undefined);
});
test('later profiles override earlier root devices and explicit pool overrides inherited selection',async()=>{
 const c=client({one:{devices:{root:{type:'disk',path:'/',pool:'local'}}},two:{devices:{root:{type:'disk',path:'/',pool:'longhorn'}}}});
 assert.equal((await resolveCreateStorage(c,{profiles:['one','two']})).poolName,'longhorn');
 assert.equal((await resolveCreateStorage(c,{profiles:['one','two'],pool:'unraid-test'})).poolName,'unraid-test');
});
test('pending, missing root and multiple roots fail before creation',async()=>{
 await assert.rejects(resolveCreateStorage(client({default:{devices:{}}}),{}),/Choose a storage/);
 await assert.rejects(resolveCreateStorage(client({default:{devices:{}}},{status:'Pending'}),{pool:'pending'}),/Pending/);
 await assert.rejects(resolveCreateStorage(client({default:{devices:{a:{type:'disk',path:'/'},b:{type:'disk',path:'/'}}}}),{}),/multiple root/);
});
test('pool-only selection adds a root disk without inventing a size',()=>{
 assert.deepEqual(buildCreateSpec({pool:'local'}).devices.root,{type:'disk',path:'/',pool:'local'});
 assert.equal(buildCreateSpec({disk:'20GiB'}).devices.root.pool,undefined);
});
