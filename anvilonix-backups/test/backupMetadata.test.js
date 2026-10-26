import test from 'node:test';import assert from 'node:assert/strict';import {Readable} from 'node:stream';import {gzipSync} from 'node:zlib';import tar from 'tar-stream';import {readBackupMetadata,parseBackupIndex} from '../lib/backupMetadata.js';
const index='name: old\nbackend: zfs\npool: local\noptimized: true\ntype: virtual-machine\nconfig:\n  container:\n    architecture: x86_64\n    profiles: [default]\n    config:\n      cloud-init.user-data: secret\n';
async function archive(name,text,type='file'){const p=tar.pack(),chunks=[];p.on('data',c=>chunks.push(c));p.entry({name,type,...(type==='symlink'?{linkname:'untrusted'}:{})},type==='file'?text:undefined);p.finalize();await new Promise(r=>p.on('end',r));return gzipSync(Buffer.concat(chunks));}
test('Incus metadata projection reports format requirements and strips all guest configuration',()=>{const d=parseBackupIndex(index,'old');assert.equal(d.driver,'zfs');assert.equal(d.optimized,true);assert.equal(d.type,'virtual-machine');assert.deepEqual(d.profiles,['default']);assert.equal(JSON.stringify(d).includes('secret'),false);assert.match(d.indexDigest,/^[a-f0-9]{64}$/);});
test('metadata probe reads a gzip/tar prefix, closes streams and never extracts to disk',async()=>{const data=await archive('backup/index.yaml',index);let input;const d=await readBackupMetadata({storageTarget:{download:async()=>input=Readable.from([data])},key:'archive',instance:'old'});assert.equal(d.instance,'old');assert.equal(input.destroyed,true);});
test('missing index, malformed gzip, aliases, duplicate keys and mismatched instance identity fail closed',async()=>{
 for(const text of [index+'name: duplicate\n',index.replace('optimized: true','optimized: "true"'),index.replace('name: old','name: wrong'),index.replace('profiles: [default]','profiles: &p [default]\n    devices: *p')])assert.throws(()=>parseBackupIndex(text,'old'),/unsupported/);
 for(const data of [Buffer.from('bad gzip'),await archive('untrusted/index.yaml',index),await archive('backup/index.yaml',index,'symlink')])await assert.rejects(readBackupMetadata({storageTarget:{download:async()=>Readable.from([data])},key:'archive',instance:'old'}),/unsupported/);
});
test('oversized metadata, decompression bombs and stalled streams are bounded',async()=>{
 assert.throws(()=>parseBackupIndex('x'.repeat(1024*1024+1),'old'),/unsupported/);
 const data=await archive('backup/padding','a'.repeat(5*1024*1024));await assert.rejects(readBackupMetadata({storageTarget:{download:async()=>Readable.from([data])},key:'archive',instance:'old'}),/unsupported/);
 const stalled=new Readable({read(){}});await assert.rejects(readBackupMetadata({storageTarget:{download:async()=>stalled},key:'archive',instance:'old',timeoutMs:20}),/unsupported/);assert.equal(stalled.destroyed,true);
});

test('metadata detects data disks in expanded inherited devices without exposing guest secrets',()=>{
 const d=parseBackupIndex(index+'    expanded_devices:\n      longhorn:\n        type: disk\n        pool: local\n        source: production-data\n','old');assert.deepEqual(d.dependentDevices,['longhorn']);assert.equal(JSON.stringify(d).includes('production-data'),false);
});

test('unsupported isolation inventory leaves ordinary archive metadata readable',()=>{
 const text='name: demo\npool: pool\nbackend: btrfs\noptimized: true\nconfig:\n  container:\n    profiles: []\n    devices:\n      legacy device:\n        type: nic\n    expanded_devices:\n      root:\n        type: disk\n        path: /\n        size: 10GiB\n';const m=parseBackupIndex(text,'demo');assert.equal(m.instance,'demo');assert.equal(m.isolation,null);
});
