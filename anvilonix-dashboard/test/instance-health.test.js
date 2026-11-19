import test from 'node:test';
import assert from 'node:assert/strict';
import {instanceMetrics,instanceHealth,createHistory,sparkline,duration} from '../public/workspace/instance-health.js';
import {instanceFields} from '../lib/aggregate.js';

const NOW=Date.parse('2026-11-19T12:00:00Z'),H=3600000;
const inst=(o={})=>({serverId:'lab',serverName:'Lab',name:'web',type:'container',status:'Running',ipv4:'10.0.0.5',memoryUsed:512*1024**2,diskUsed:2*1024**3,diskTotal:10*1024**3,startedAt:'2026-11-19T09:00:00Z',...o});
const snap=(o={})=>({alerts:{status:'connected',data:{active:[]}},backups:{status:'connected',data:{coverage:[{serverId:'lab',instance:'web',coverage:'stored',backupCount:3,latestBackup:{createdAt:new Date(NOW-5*H).toISOString()}}]}},
 monitoring:{status:'connected',data:{nodes:[{id:'n1',serverId:'lab'},{id:'n2',serverId:'other'}],workloads:[{id:'w1',name:'web',nodeId:'n1',cpuPercent:12.5,memoryUsed:600*1024**2,memoryAllocated:1024**3},{id:'w2',name:'web',nodeId:'n2',cpuPercent:99}]}},
 updates:{data:{guests:{}}},deployments:{data:[]},...o});

test('metrics join Monitoring on name and connection, and fall back to Control',()=>{
 const m=instanceMetrics(snap(),inst());
 assert.deepEqual(m,{cpuPercent:12.5,memoryUsed:600*1024**2,memoryLimit:1024**3,diskUsed:2*1024**3,diskTotal:10*1024**3,ipv4:'10.0.0.5',startedAt:'2026-11-19T09:00:00Z',measured:true});
 const plain=instanceMetrics(snap({monitoring:{status:'unconfigured'}}),inst());
 assert.equal(plain.cpuPercent,null);assert.equal(plain.memoryUsed,512*1024**2);assert.equal(plain.memoryLimit,null);
 const stopped=instanceMetrics(snap(),inst({status:'Stopped'}));
 assert.equal(stopped.cpuPercent,null);assert.equal(stopped.ipv4,null);assert.equal(stopped.diskUsed,2*1024**3,'disk is still reported');
});

test('a running, backed-up instance with nothing open is healthy',()=>{
 const h=instanceHealth(snap(),inst(),NOW);
 assert.equal(h.level,'good');assert.ok(h.reasons.some(r=>r.text==='Last backup 5h ago'));
});

test('the worst reason decides, and reasons are sorted worst first',()=>{
 const s=snap({alerts:{status:'connected',data:{active:[{serverId:'lab',subject:'web',severity:'warning',title:'High memory'},{serverId:'other',subject:'web',severity:'critical',title:'Elsewhere'}]}},updates:{data:{guests:{lab:{web:{pending:4}}}}}});
 const h=instanceHealth(s,inst(),NOW);
 assert.equal(h.level,'warn');assert.deepEqual(h.reasons.filter(r=>r.level==='warn').map(r=>r.text),['High memory','4 package updates pending']);
 assert.ok(!h.reasons.some(r=>r.text==='Elsewhere'),'alerts from another connection do not count');
 const old=snap();old.backups.data.coverage[0].latestBackup.createdAt=new Date(NOW-9*24*H).toISOString();
 assert.equal(instanceHealth(old,inst(),NOW).level,'bad');assert.equal(instanceHealth(old,inst(),NOW).reasons[0].text,'Last backup 9d ago');
 const full=instanceHealth(snap(),inst({diskUsed:9.7*1024**3}),NOW);assert.equal(full.level,'bad');assert.match(full.reasons[0].text,/^Disk 97% full$/);
 assert.equal(instanceHealth(snap(),inst({status:'Error'}),NOW).level,'bad');
});

test('stopped is "off", missing sources are "unknown", never healthy',()=>{
 assert.equal(instanceHealth(snap(),inst({status:'Stopped'}),NOW).level,'off');
 const noAlerts=instanceHealth(snap({alerts:{status:'unavailable'}}),inst(),NOW);assert.equal(noAlerts.level,'unknown');
 const missing=snap();missing.backups.data.coverage[0].coverage='missing';assert.equal(instanceHealth(missing,inst(),NOW).level,'warn');
 assert.equal(instanceHealth(snap({backups:{status:'unconfigured'}}),inst(),NOW).level,'good','Backups not added is not a problem');
 const failed=snap({deployments:{data:[{serverId:'lab',instanceName:'web',status:'created',serviceStatus:'setup-failed'}]}});
 assert.equal(instanceHealth(failed,inst(),NOW).level,'bad');
});

test('history keeps a short trend per instance and sparklines are plain SVG',()=>{
 const h=createHistory(3),i=inst();
 for(let n=0;n<5;n++)h.record(snap(),[i],NOW+n*30000);
 assert.equal(h.get(i).length,3);assert.equal(h.get(i)[0].cpu,12.5);
 h.record(snap(),[i],NOW+4*30000+1000);assert.equal(h.get(i).length,3,'samples closer than 5s are skipped');
 assert.equal(sparkline([1]),'');assert.match(sparkline([0,50,100],{max:100}),/^<svg class="sparkline"[^>]*><polyline points="0.0,26.0 60.0,14.0 120.0,2.0"/);
 assert.doesNotMatch(sparkline([1,2]),/style=/);
 assert.equal(duration(30*60000),'30m');assert.equal(duration(5*H),'5h');assert.equal(duration(72*H),'3d');
});

test('the aggregator keeps only well-formed usage values',()=>{
 const f=instanceFields({name:'a',status:'Running',type:'container',ipv4:'not-an-ip',memory:-1,diskUsed:5,diskTotal:0,startedAt:'yesterday'});
 assert.deepEqual([f.ipv4,f.memoryUsed,f.diskUsed,f.diskTotal,f.startedAt],[null,null,5,null,null]);
 assert.equal(instanceFields({name:'a',status:'Stopped',memory:100}).memoryUsed,null,'a stopped instance uses no memory');
});
