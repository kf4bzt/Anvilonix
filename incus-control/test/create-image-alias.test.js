import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCreateSpec} from '../lib/createInstanceSpec.js';
test('CLI images prefix is removed for VM and container API aliases',()=>{
 for(const type of ['container','virtual-machine']) {
  const body={name:'test',type,image:' images:ubuntu/noble/cloud '};
  assert.deepEqual(buildCreateSpec(body).source,{type:'image',alias:'ubuntu/noble/cloud',server:'https://images.linuxcontainers.org',protocol:'simplestreams'});
  assert.equal(buildCreateSpec({...body,image:'ubuntu/noble/cloud'}).source.alias,'ubuntu/noble/cloud');
 }
});
test('OCI tags and local fingerprints remain unchanged',()=>{
 assert.equal(buildCreateSpec({name:'test',protocol:'oci',image:'nginx:alpine'}).source.alias,'nginx:alpine');
 assert.deepEqual(buildCreateSpec({name:'test',imageFingerprint:'abc123'}).source,{type:'image',fingerprint:'abc123'});
});
test('empty aliases and unsupported CLI remotes fail before creation',()=>{
 for(const image of ['images:','ubuntu:noble','']) assert.throws(()=>buildCreateSpec({name:'test',image}),/image alias/);
});
