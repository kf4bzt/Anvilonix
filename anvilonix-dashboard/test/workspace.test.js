import test from 'node:test';
import assert from 'node:assert/strict';
import { instancesOf, deploymentFor, backupCandidates, safeUrl, searchItems } from '../public/workspace/model.js';
import { collect } from '../lib/aggregate.js';
const snapshot = {fleet:{data:[{id:'a',name:'Cluster A',reachable:true,instances:[{name:'web',status:'Running'}]},{id:'b',name:'Cluster B',reachable:true,instances:[{name:'web',status:'Stopped'}]}]},deployments:{data:[{id:'right',serverId:'a',instanceName:'web',status:'created',deployedAt:'2026-10-09'},{id:'wrong',serverId:'b',instanceName:'web',status:'created',deployedAt:'2026-10-10'},{id:'deleted',serverId:'a',instanceName:'web',status:'deleted',deployedAt:'2026-10-11'}]},backups:{data:{resources:[{instance:'web',sourceId:'unmapped',backupCount:5}]}}};
test('instance context binds deployments to the correct server and excludes deleted records',()=>{
 const instances=instancesOf(snapshot);assert.equal(instances.length,2);assert.equal(deploymentFor(snapshot,instances[0]).id,'right');assert.equal(deploymentFor(snapshot,instances[1]).id,'wrong');
});
test('ambiguous same-name backups cannot establish instance protection',()=>{
 assert.deepEqual(backupCandidates(snapshot,instancesOf(snapshot)[0]),[]);
 const unique=structuredClone(snapshot);unique.fleet.data.pop();assert.equal(backupCandidates(unique,instancesOf(unique)[0]).length,0);unique.backups.data.resources[0].serverId='a';assert.equal(backupCandidates(unique,instancesOf(unique)[0]).length,1);
});
test('search covers fleet and catalog without interpreting regex or HTML',()=>{
 assert.equal(searchItems(snapshot,[{name:'Web server',category:'web',description:'Nginx'}],'web').length,3);
 assert.equal(searchItems(snapshot,[],'[').length,0);assert.equal(searchItems(snapshot,[],'Cluster A').length,1);
});
test('launch URLs reject executable schemes and embedded credentials',()=>{
 for(const value of ['javascript:alert(1)','data:text/html,x','https://admin:secret@example.org','//example.org'])assert.equal(safeUrl(value),null);
 assert.equal(safeUrl('https://lab.example.org'),'https://lab.example.org/');
});
test('workspace adapter preserves readiness evidence while minimizing deployment payloads',async()=>{
 const control={request:async path=>path==='/api/servers'?[]:path==='/api/alerts'?{active:[]}:[]};
 const deploy={request:async path=>path==='/api/servers'?[{id:'a',name:'Cluster A',apiUrl:'https://example.org:8443'}]:[{id:'d',serverId:'a',instanceName:'web',status:'created',serviceStatus:'ready',verification:{status:'ready',checkedAt:'2026-10-09',message:'Verified',privateLog:'secret'},cloudInit:'secret'}]};
 const result=await collect({control,deploy});assert.equal(result.deployments.data[0].serverId,'a');assert.equal(result.deployments.data[0].serverName,'Cluster A');assert.equal(result.deployments.data[0].serviceStatus,'ready');assert.equal(result.deployments.data[0].verification.checkedAt,'2026-10-09');assert.equal(JSON.stringify(result).includes('secret'),false);
});
