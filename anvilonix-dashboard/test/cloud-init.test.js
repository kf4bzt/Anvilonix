import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudInitPreset} from '../public/workspace/cloudInitPresets.js';
import {appendCloudSnippet,accountCloudInit,bindCloudInitEditor} from '../public/workspace/cloud-init-ui.js';
import {validateInstanceCreate} from '../lib/instanceCreate.js';
const choice={profiles:[{name:'default'}],pools:[{name:'data',status:'Created'}],networks:[],members:[],local:[],remote:[{alias:'debian/13/cloud',container:true,vm:true}]};
const body={name:'test',type:'container',cpu:2,memory:'1GiB',disk:'8GiB',profiles:['default'],pool:'data',imageSource:'remote',image:'debian/13/cloud',start:false};
test('account templates retain family groups, quote console passwords and disable SSH password login',()=>{
 const password='quoted: "value"\n#literal';for(const family of ['debian','rhel']){const yaml=cloudInitPreset({family,username:'testuser',password});assert.equal(JSON.parse(yaml.match(/plain_text_passwd: (.*)/)[1]),password);assert.ok(yaml.includes(`groups: [${family==='rhel'?'wheel':'sudo'}]`));assert.ok(yaml.includes('ssh_pwauth: false'));assert.ok(yaml.includes('lock_passwd: false'));}
});
test('key-only accounts stay locked and invalid/private keys and root user are rejected',()=>{
 const yaml=cloudInitPreset({family:'rhel',username:'testuser',sshKey:'ssh-ed25519 AAAA test'});assert.ok(yaml.includes('lock_passwd: true'));assert.ok(yaml.includes('NOPASSWD:ALL'));assert.ok(!yaml.includes('plain_text_passwd'));
 for(const values of [{username:'root',password:'test'},{username:'testuser'},{username:'testuser',sshKey:'-----BEGIN PRIVATE KEY-----'}])assert.throws(()=>cloudInitPreset({family:'debian',...values}));
});
test('account generation requires an explicit cloud catalog image and never replaces existing YAML',()=>{
 const values={family:'debian',username:'testuser',password:'test'};for(const selection of [{imageSource:'local',image:'hash',current:''},{imageSource:'remote',image:'debian/13/default',current:''},{imageSource:'remote',image:'debian/13/cloud',current:'#cloud-config\npackages: []'}])assert.throws(()=>accountCloudInit(values,selection));assert.ok(accountCloudInit(values,{imageSource:'remote',image:'debian/13/cloud',current:''}).startsWith('#cloud-config'));
});
test('snippet helpers keep existing content and reject duplicate top-level sections',()=>{
 let value=appendCloudSnippet('','packages');value=appendCloudSnippet(value,'hostname');assert.ok(value.includes('packages:\n  - htop'));assert.ok(value.includes('hostname: my-host'));assert.throws(()=>appendCloudSnippet(value,'packages'),/already exists/);assert.throws(()=>appendCloudSnippet('#cloud-config\n"packages": []','packages'),/already exists/);assert.throws(()=>appendCloudSnippet('not cloud config','user'));for(const key of ['ssh-key','packages','user','runcmd','hostname'])assert.ok(appendCloudSnippet('',key).startsWith('#cloud-config'));
});
test('generator clears its password input after success and leaves existing YAML/password intact on failure',()=>{
 const nodes=Object.fromEntries(['family','username','password','key','status','generate'].map(k=>[`[data-cloud-${k}]`,{value:'',textContent:''}]));Object.assign(nodes['[data-cloud-family]'],{value:'debian'});nodes['[data-cloud-username]'].value='testuser';nodes['[data-cloud-password]'].value='test-only-password';const form={elements:{cloudInitUserData:{value:''},imageSource:{value:'remote'},image:{value:'debian/13/cloud'}},querySelector:s=>nodes[s],querySelectorAll:()=>[]};bindCloudInitEditor(form);nodes['[data-cloud-generate]'].onclick();assert.equal(nodes['[data-cloud-password]'].value,'');assert.ok(form.elements.cloudInitUserData.value.includes('test-only-password'));const original=form.elements.cloudInitUserData.value;nodes['[data-cloud-password]'].value='unchanged';nodes['[data-cloud-generate]'].onclick();assert.equal(form.elements.cloudInitUserData.value,original);assert.equal(nodes['[data-cloud-password]'].value,'unchanged');assert.match(nodes['[data-cloud-status]'].textContent,/already contains/);
});
test('creation forwards all three cloud-init documents for both types and enforces a combined byte bound',()=>{
 const cloud={cloudInitUserData:'#cloud-config\npackages: [htop]',cloudInitVendorData:'#cloud-config\npackage_update: true',cloudInitNetworkConfig:'version: 2\nethernets: {}'};for(const type of ['container','virtual-machine']){const spec=validateInstanceCreate({...body,type,...cloud},choice);for(const key of Object.keys(cloud))assert.equal(spec[key],cloud[key]);}
 assert.throws(()=>validateInstanceCreate({...body,cloudInitVendorData:'not cloud config'},choice));assert.throws(()=>validateInstanceCreate({...body,cloudInitUserData:'#cloud-config\n'+'a'.repeat(5000),cloudInitNetworkConfig:'b'.repeat(4000)},choice),/Combined/);assert.throws(()=>validateInstanceCreate({...body,cloudInitNetworkConfig:{}},choice));
});
