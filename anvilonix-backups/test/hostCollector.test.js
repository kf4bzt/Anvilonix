import test from 'node:test';
import assert from 'node:assert/strict';
import {collectorConfig,deriveHostMetrics,createHostCollectors} from '../lib/hostCollector.js';
const config={sourceId:'s',host:'node3',url:'https://192.0.2.1:9108/v1/resources',fingerprint:'a'.repeat(64),token:'t'.repeat(48)};
const base={schemaVersion:1,hostname:'node3',bootId:'boot',uptimeSeconds:100,cpuTotal:1000,cpuIdle:800,cpuIowait:20,memoryAvailableBytes:10000,pressure:{io:{some:12}},disks:[{name:'sda',deviceId:'8:0',reads:10,writes:20,readMs:100,writeMs:200,ioMs:100,inFlight:1}]};
test('collector registration rejects plaintext, duplicate identities, invalid pins and embedded credentials',()=>{
 assert.equal(collectorConfig(JSON.stringify([config])).length,1);
 for(const rows of [[{...config,url:'http://192.0.2.1:9108/v1/resources'}],[config,config],[{...config,fingerprint:'bad'}],[{...config,url:'https://user:pass@example/v1/resources'}]])assert.throws(()=>collectorConfig(JSON.stringify(rows)));
});
test('CPU/disk deltas require a valid same-boot interval; idle or reset latency stays unknown',()=>{
 const current=structuredClone(base);current.uptimeSeconds+=10;current.cpuTotal+=1000;current.cpuIdle+=500;current.cpuIowait+=100;Object.assign(current.disks[0],{reads:20,writes:30,readMs:150,writeMs:250,ioMs:600});
 const m=deriveHostMetrics(base,current);assert.equal(m.cpuPercent,50);assert.equal(m.ioWaitPercent,10);assert.equal(m.disks[0].awaitMs,5);assert.equal(m.disks[0].busyPercent,5);assert.equal(m.ioPressure,12);
 assert.equal(deriveHostMetrics(null,current).cpuPercent,null);assert.equal(deriveHostMetrics(base,{...current,bootId:'other'}).disks[0].awaitMs,null);assert.equal(deriveHostMetrics(base,{...current,uptimeSeconds:500}).cpuPercent,null);
 assert.equal(deriveHostMetrics(base,{...base,uptimeSeconds:110,cpuTotal:2000}).disks[0].awaitMs,null);
});
test('collector hostname binding, failures and missing config never return another host\'s measurements',async()=>{
 const sample=createHostCollectors([config],async()=>({...base,hostname:'wrong'}));assert.equal((await sample({source:{id:'s'},host:'node3'})).collectorState,'unavailable');assert.equal((await sample({source:{id:'other'},host:'node3'})).collectorState,'not-configured');
 const ok=createHostCollectors([config],async()=>base);const r=await ok({source:{id:'s'},host:'node3'});assert.equal(r.collectorState,'connected');assert.equal(r.metrics.cpuPercent,null);assert.equal(r.metrics.memoryAvailableBytes,10000);
});
test('TLS pin is checked before any bearer token is sent; valid pinned metrics are accepted',async t=>{
 const {mkdtemp,readFile,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path'),{execFile}=await import('node:child_process'),{promisify}=await import('node:util'),https=await import('node:https'),{X509Certificate}=await import('node:crypto'),{fetchCollector}=await import('../lib/hostCollector.js');
 const dir=await mkdtemp(join(tmpdir(),'collector-tls-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await promisify(execFile)('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=collector-test','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem')]);
 const cert=await readFile(join(dir,'cert.pem')),key=await readFile(join(dir,'key.pem'));let requests=0;
 const server=https.createServer({cert,key},(req,res)=>{requests++;assert.equal(req.headers.authorization,'Bearer '+config.token);res.end(JSON.stringify(base));});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
 const address={...config,url:`https://127.0.0.1:${server.address().port}/v1/resources`,fingerprint:new X509Certificate(cert).fingerprint256.replace(/:/g,'').toLowerCase()};
 await assert.rejects(fetchCollector({...address,fingerprint:'0'.repeat(64)}),/unavailable/);assert.equal(requests,0);
 assert.equal((await fetchCollector(address)).hostname,'node3');assert.equal(requests,1);
});
