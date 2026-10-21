import test from 'node:test';
import assert from 'node:assert/strict';
import {deploymentRouteSuggestion,matchingDeploymentRoute} from '../public/workspace/gateway-publish.js';
const record={id:'d',instanceName:'web',serverId:'lab',status:'created',serviceStatus:'ready',appUrl:'http://192.168.1.50:18080/ui'};
const snapshot={fleet:{data:[{id:'lab',reachable:true,instances:[{name:'web',status:'Running'}]}]}};
test('publishing suggests actual mapped endpoint and binds the matching live connection',()=>{
 const r=deploymentRouteSuggestion(record,snapshot,'example.com');
 assert.equal(r.address,'192.168.1.50');assert.equal(r.port,18080);assert.equal(r.hostname,'web.example.com');
 assert.equal(r.serverId,'lab');assert.equal(r.instanceName,'web');assert.equal(r.tls,'public');assert.equal(r.redirectHTTP,true);
 assert.equal(r.id,undefined);assert.equal(r.backendProtocol,'http');assert.equal(r.path,undefined);
});
test('ready creation, running instance and reachable exact connection are all required',()=>{
 for(const patch of [{status:'deleted'},{status:'delete-uncertain'},{serviceStatus:'unverified'},{serverId:'other'},{instanceName:'missing'}])assert.equal(deploymentRouteSuggestion({...record,...patch},snapshot),null);
 const clone=structuredClone(snapshot);clone.fleet.data[0].reachable=false;assert.equal(deploymentRouteSuggestion(record,clone),null);
 clone.fleet.data[0].reachable=true;clone.fleet.data[0].instances[0].status='Stopped';assert.equal(deploymentRouteSuggestion(record,clone),null);
});
test('public, loopback, metadata, hostname and credential-bearing app URLs cannot suggest a probe endpoint',()=>{
 for(const appUrl of ['http://127.0.0.1/','http://169.254.169.254/','http://8.8.8.8/','http://example.com/','http://192.168.1.50:2019/','http://u:p@192.168.1.50/','ftp://192.168.1.50/','http://[::1]/',null])assert.equal(deploymentRouteSuggestion({...record,appUrl},snapshot),null,appUrl);
});
test('HTTPS backend retains verification requirement and never guesses a certificate identity',()=>{
 const r=deploymentRouteSuggestion({...record,appUrl:'https://10.0.0.5/admin'},snapshot);
 assert.equal(r.port,443);assert.equal(r.backendProtocol,'https');assert.equal(r.backendTLSName,'');assert.equal(r.backendTrust,'system');
});
test('unsupported instance DNS label or missing zone leaves the hostname for explicit entry',()=>{
 assert.equal(deploymentRouteSuggestion(record,snapshot).hostname,'');
 const s=structuredClone(snapshot);s.fleet.data[0].instances[0].name='web_name';
 assert.equal(deploymentRouteSuggestion({...record,instanceName:'web_name'},s,'example.com').hostname,'');
});
test('duplicates match bound instance or exact backend, including disabled routes',()=>{
 const r=deploymentRouteSuggestion(record,snapshot,'example.com');
 const linked={serverId:'lab',instanceName:'web',hostname:'existing.example.com',enabled:false};
 assert.equal(matchingDeploymentRoute(r,[linked]),linked);
 const endpoint={address:r.address,port:r.port,hostname:'old.example.com'};assert.equal(matchingDeploymentRoute(r,[endpoint]),endpoint);
 assert.equal(matchingDeploymentRoute(r,[{...endpoint,port:8080}]),undefined);
 assert.equal(matchingDeploymentRoute(r,[{...endpoint,backendProtocol:'https'}]),undefined);
 assert.equal(matchingDeploymentRoute(r,[{serverId:'other',instanceName:'web'}]),undefined);
});
