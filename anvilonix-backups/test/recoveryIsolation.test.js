import test from 'node:test';
import assert from 'node:assert/strict';
import {backupIsolationSummary,recoveryIsolationPlan,devicesAreIsolated} from '../lib/recoveryIsolation.js';
const config={profiles:['default'],devices:{data:{type:'disk',source:'secret',path:'/data',pool:'prod'}},expanded_devices:{root:{type:'disk',path:'/',size:'10GiB',pool:'pool'},eth0:{type:'nic',network:'private-net'},data:{type:'disk',source:'secret',path:'/data',pool:'prod',readonly:'true'}}};
const meta=()=>({profilesKnown:true,profiles:['default'],isolation:backupIsolationSummary({config:{},snapshots:[]},config)});
const row={status:'completed',verification:'sha256-gzip-metadata',coverage:{scope:'system',includeSnapshots:false},bytes:7,sha256:'a'.repeat(64)};
test('isolation metadata records property names, capacity and inventory without source values',()=>{
 const s=meta().isolation;assert.equal(s.rootBytes,10*1024**3);assert.equal(s.rootDevice,'root');assert.equal(JSON.stringify(s).includes('secret'),false);assert.equal(JSON.stringify(s).includes('private-net'),false);assert.equal(s.snapshotCount,0);assert.equal(backupIsolationSummary({},{}),null);
});
test('native overrides blank every archived and inherited property, preserve root and mask every other device',()=>{
 const p=recoveryIsolationPlan(meta(),[{name:'default',devices:{eth0:{type:'nic',nictype:'bridged',parent:'br0'},gpu:{type:'gpu',pci:'00:00.0'},host:{type:'disk',source:'/host',path:'/host'}}}],row);
 assert.deepEqual(p.maskedDevices.map(d=>d.name),['data','eth0','gpu','host']);assert.ok(p.overrides.includes('data,readonly='));assert.ok(p.overrides.includes('eth0,parent='));assert.ok(p.overrides.includes('eth0,network='));assert.ok(p.overrides.includes('host,source='));assert.ok(p.overrides.includes('gpu,type=none'));assert.equal(p.overrides.some(s=>s.startsWith('root,')),false);assert.equal(p.overrides.join(' ').includes('secret'),false);
});
test('unverified, local, full, snapshot-bearing or incomplete archives cannot opt into isolation',()=>{
 for(const r of [undefined,{...row,status:'failed'},{...row,sha256:''},{...row,bytes:-1},{...row,coverage:{scope:'full',includeSnapshots:false}},{...row,coverage:{scope:'system',includeSnapshots:true}}])assert.throws(()=>recoveryIsolationPlan(meta(),[],r));
 for(const key of ['snapshotCount','snapshotConfigCount','includedVolumeCount']){const m=meta();m.isolation[key]=1;assert.throws(()=>recoveryIsolationPlan(m,[],row));}
 for(const m of [{...meta(),profilesKnown:false},{...meta(),isolation:null},{...meta(),isolation:{...meta().isolation,rootBytes:null}}])assert.throws(()=>recoveryIsolationPlan(m,[],row));
});
test('unrepresentable names, properties and oversized header plans fail closed',()=>{
 for(const bad of [{'bad device':{type:'nic'}},{eth0:{'bad,key':'value'}},{eth0:{type:42}}])assert.throws(()=>backupIsolationSummary({config:{}},{devices:bad,expanded_devices:config.expanded_devices}));
 const devices={};for(let i=0;i<100;i++)devices['device'+i]={'type':'nic',['p'.repeat(100)]:'value'};assert.throws(()=>recoveryIsolationPlan(meta(),[{name:'default',devices}],row),/size limit/);
});
test('post-import isolation requires local masks and only root or none expanded devices',()=>{
 const live={devices:{eth0:{type:'none'},data:{type:'none'}},expanded_devices:{root:config.expanded_devices.root}};
 assert.equal(devicesAreIsolated(live,['eth0','data']),true);assert.equal(devicesAreIsolated({...live,expanded_devices:{...live.expanded_devices,eth0:{type:'nic'}}},['eth0','data']),false);assert.equal(devicesAreIsolated(live,['other']),false);assert.equal(devicesAreIsolated({devices:live.devices},['eth0']),false);
});

test('only a journal-approved exact read-only disk can replace an imported mask',()=>{const binding={device:'data',config:{type:'disk',pool:'recovery',source:'copy',path:'/mnt/data',readonly:'true'}},live={devices:{data:binding.config,eth0:{type:'none'}},expanded_devices:{root:{type:'disk',path:'/'},data:binding.config,eth0:{type:'none'}}};assert.equal(devicesAreIsolated(live,['data','eth0'],[binding]),true);assert.equal(devicesAreIsolated(live,['data','eth0']),false);assert.equal(devicesAreIsolated({...live,expanded_devices:{...live.expanded_devices,eth0:{type:'nic'}}},['data','eth0'],[binding]),false);assert.equal(devicesAreIsolated(live,['eth0'],[binding]),false);assert.equal(devicesAreIsolated(live,['data','eth0'],[{...binding,config:{...binding.config,readonly:'false'}}]),false);});
