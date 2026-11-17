import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createSampler, createHostSampler, equalSecret, fetchJson, validateUrl, validateSnapshot } from '../lib.js';
import { createHandler } from '../server.js';

const fixture=(seconds,at,nodeId='n')=>({schemaVersion:1,generatedAt:new Date(at).toISOString(),servers:[],storage:[],nodes:[{id:'n'}],workloads:[{id:'w',nodeId,status:'Running',cpuSeconds:seconds,cpuAllocated:2,memoryAllocated:10,sampledAt:new Date(at).toISOString()}]});
test('CPU rates use time deltas; warmup, cached reads, resets and migrations are unknown',()=>{
  const sample=createSampler();assert.equal(sample(fixture(10,100000)).workloads[0].cpuCoresUsed,null);
  assert.equal(sample(fixture(20,110000)).workloads[0].cpuCoresUsed,1);
  assert.equal(sample(fixture(20,110000)),null);
  assert.equal(sample(fixture(25,120000)).workloads[0].cpuPercent,25);
  assert.equal(sample(fixture(1,130000)).workloads[0].cpuCoresUsed,null);
  assert.equal(sample(fixture(5,140000,'new')).workloads[0].cpuCoresUsed,null);
  assert.equal(sample(fixture(50,400000,'new')).workloads[0].cpuCoresUsed,null);
});
test('host CPU distinguishes busy from idle and resets on reboot',()=>{
  const sample=createHostSampler();assert.equal(sample('n',{bootId:'a',cpuTotal:100,cpuIdle:50}),null);
  assert.equal(sample('n',{bootId:'a',cpuTotal:200,cpuIdle:75}),75);
  assert.equal(sample('n',{bootId:'b',cpuTotal:20,cpuIdle:5}),null);
});
test('upstream failures and invalid payloads are rejected',async()=>{
  await assert.rejects(fetchJson('http://example','secret',async()=>({ok:false,status:401})),/401/);
  assert.throws(()=>validateUrl('file:///etc/passwd'));
  assert.throws(()=>validateUrl('http://user:password@example'));
  assert.throws(()=>validateSnapshot({}));assert.ok(equalSecret('same','same'));assert.ok(!equalSecret('same','different'));
});
test('dashboard HTTP auth, read-only methods, health and strict static allowlist',async t=>{
  const server=http.createServer(createHandler({getState:()=>({snapshot:null,error:null}),username:'viewer',password:'very-secret-password'}));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base=`http://127.0.0.1:${server.address().port}`;
  const health=await fetch(base+'/healthz');assert.equal(health.status,200);
  const {readFile}=await import('node:fs/promises');
  assert.equal((await health.json()).version,JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version);
  assert.equal((await fetch(base+'/api/snapshot')).status,401);
  const headers={authorization:'Basic '+Buffer.from('viewer:very-secret-password').toString('base64')};
  const response=await fetch(base+'/api/snapshot',{headers});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal((await fetch(base+'/.env',{headers})).status,404);
  assert.equal((await fetch(base+'/api/snapshot',{headers,method:'POST'})).status,405);
  const palette=await fetch(base+'/anvilonix-palette.css',{headers});
  assert.equal(palette.status,200);assert.match(palette.headers.get('content-type'),/text\/css/);assert.match(await palette.text(),/--anvilonix-canvas: #060913/);
  const html=await fetch(base+'/',{headers});assert.equal(html.status,200);assert.match(html.headers.get('content-security-policy'),/frame-ancestors 'none'/);
});
test('the image copies every module server.js imports',async()=>{
  const {readFile}=await import('node:fs/promises');const root=new URL('../',import.meta.url);
  const copied=(await readFile(new URL('Dockerfile',root),'utf8')).split('\n').filter(l=>l.startsWith('COPY')).flatMap(l=>l.split(/\s+/).slice(1,-1));
  const seen=new Set(),queue=['server.js'];
  while(queue.length){const file=queue.pop();if(seen.has(file))continue;seen.add(file);
    for(const [,dep] of (await readFile(new URL(file,root),'utf8')).matchAll(/from\s+'\.\/([^']+)'/g))queue.push(dep);}
  for(const file of seen)assert.ok(copied.includes(file)||copied.includes('*.js'),`Dockerfile does not copy ${file}`);
});
test('public build metadata reports image identity without opening protected monitoring data',async t=>{
 const metadata={schemaVersion:1,app:'anvilonix-monitoring',version:'1.0.0',revision:'a'.repeat(40),paletteSha256:'b'.repeat(64),builtAt:'2026-11-16T00:00:00Z'};
 const server=http.createServer(createHandler({getState:()=>({private:true}),username:'viewer',password:'secret-password',getBuildInfo:async()=>metadata}));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base=`http://127.0.0.1:${server.address().port}`,r=await fetch(base+'/build-info.json');assert.equal(r.status,200);assert.deepEqual(await r.json(),metadata);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal((await fetch(base+'/api/snapshot')).status,401);assert.equal((await fetch(base+'/build-info.json',{method:'POST'})).status,405);
});
