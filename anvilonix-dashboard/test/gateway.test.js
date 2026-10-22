import test from 'node:test';
import {integration} from './_integration.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import {mkdtemp,rm,readFile,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createGateway,validateRoute,gatewayCaddyfile,gatewayTLSOptions} from '../lib/gateway.js';
import {createApp} from '../app.js';
const route={hostname:'app.example.com',address:'192.168.1.50',port:8080,tls:'http',enabled:true,serverId:'',instanceName:''};
async function setup(t,{httpUrl,httpsUrl,caFile,legacy=false}={}){
 const dir=await mkdtemp(join(tmpdir(),'gateway-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));let role='admin',uuid='uuid1',revision=1,config={source:gatewayCaddyfile([],'http://engine.test:2019','',[],[],!legacy)},mutations=0,reject=false,lost=false,time=1000;
 const fetcher=async(url,o={})=>{const path=new URL(url).pathname;if(path==='/adapt')return new Response(JSON.stringify({result:{source:o.body}}));if(o.method==='POST'){mutations++;if(o.headers['If-Match']!=='"'+revision+'"')return new Response('{}',{status:412});if(reject)return new Response('{}',{status:400});config=JSON.parse(o.body);revision++;if(lost)throw Error('Network lost');return new Response('');}return new Response(JSON.stringify(config),{headers:{etag:'"'+revision+'"'}});};
 const client={login:async(username)=>({username,role}),request:async p=>p==='/api/me'?{username:'admin',role}:p.includes('/instances/')?{name:'web',config:{'volatile.uuid':uuid}}:[]};
 const app=createApp({sessionSecret:'s'.repeat(48),dataDir:dir,apps:{},controlUrl:'https://control.test'},{clientFactory:()=>client,clock:()=>time});
 // Replace only the engine-enabled router for deterministic transport tests.
 if(legacy){await mkdir(join(dir,'test-engine'),{recursive:true});await writeFile(join(dir,'test-engine','gateway.json'),JSON.stringify({version:0,routes:[],appliedRoutes:[],history:[],operations:[],pending:null}));}
 const gateway=createGateway({dataDir:join(dir,'test-engine'),adminUrl:'http://engine.test:2019',httpUrl,httpsUrl,caFile,fetcher,clock:()=>time});
 const express=(await import('express')).default,engineApp=express();engineApp.use(express.json());const session={user:{username:'admin'},expires:1e9,control:client};engineApp.use((req,res,next)=>{req.dashboard=session;next();});engineApp.use('/gateway',gateway.router);engineApp.use((e,req,res,next)=>res.status(e.statusCode||502).json({error:e.message}));
 const agent=request(engineApp),draft=async(r=route)=>{const p=await agent.post('/gateway/routes/preview').send({action:'save',route:r}).expect(200);await agent.post('/gateway/routes/apply').send({reviewId:p.body.reviewId,confirmName:p.body.route.hostname}).expect(200);return p.body.route;};
 return {app,agent,gateway,dir,session,fetcher,draft,uuid:v=>uuid=v,role:v=>role=v,time:v=>time=v,reject:()=>reject=true,lost:()=>lost=true,drift:()=>{config={external:true};revision++;},mutations:()=>mutations,config:()=>config};
}
integration('Gateway APIs require signed-in Control administrator and reject cross-origin writes',async t=>{const x=await setup(t);await request(x.app).get('/api/workspace/gateway').expect(401);const a=request.agent(x.app);await a.post('/api/auth/login').send({username:'admin',password:'test'}).expect(200);await a.get('/api/workspace/gateway').expect(200);await a.post('/api/workspace/gateway/routes/preview').set('Origin','https://evil.test').send({}).expect(403);x.role('viewer');await a.get('/api/workspace/gateway').expect(403);});
integration('route validation rejects injection, wildcards, public backends, admin ports and unknown fields',()=>{
 for(const patch of [{hostname:'x.example.com\nadmin :9999'},{hostname:'*.example.com'},{hostname:'http://example.com'},{hostname:'127.0.0.1'},{address:'127.0.0.1'},{address:'169.254.169.254'},{address:'8.8.8.8'},{port:2019},{port:1.5},{tls:'insecure'},{cloudInit:'private'}])assert.throws(()=>validateRoute({...route,...patch}));
 assert.equal(validateRoute({...route,hostname:'APP.EXAMPLE.COM'}).hostname,'app.example.com');
 assert.throws(()=>validateRoute({...route,hostname:'app.test',tls:'public'}));
 assert.ok(gatewayCaddyfile([validateRoute({...route,tls:'internal'})]).includes('tls internal'));
 assert.ok(!gatewayCaddyfile([{...route,enabled:false}]).includes('app.example.com'));
});
integration('draft saves do not touch traffic and duplicate normalized hostnames are rejected',async t=>{const x=await setup(t);await x.draft();assert.equal(x.mutations(),0);const s=(await x.agent.get('/gateway').expect(200)).body;assert.equal(s.routes.length,1);assert.equal(s.appliedRoutes.length,0);assert.equal(s.history.length,2);await x.agent.post('/gateway/routes/preview').send({action:'save',route:{...route,hostname:'APP.EXAMPLE.COM'}}).expect(409);});
integration('route reviews expire, are single-use and refuse concurrent edits',async t=>{const x=await setup(t);const p=(await x.agent.post('/gateway/routes/preview').send({action:'save',route}).expect(200)).body;await x.draft({...route,hostname:'other.example.com'});await x.agent.post('/gateway/routes/apply').send({reviewId:p.reviewId,confirmName:route.hostname}).expect(409);const q=(await x.agent.post('/gateway/routes/preview').send({action:'save',route}).expect(200)).body;x.time(400000);await x.agent.post('/gateway/routes/apply').send({reviewId:q.reviewId,confirmName:route.hostname}).expect(409);});
integration('linked route review rejects a replaced instance and revoked administrator role',async t=>{const x=await setup(t);const p=(await x.agent.post('/gateway/routes/preview').send({action:'save',route:{...route,serverId:'lab',instanceName:'web'}}).expect(200)).body;x.uuid('replaced');await x.agent.post('/gateway/routes/apply').send({reviewId:p.reviewId,confirmName:route.hostname}).expect(409);const q=(await x.agent.post('/gateway/routes/preview').send({action:'save',route}).expect(200)).body;x.role('viewer');await x.agent.post('/gateway/routes/apply').send({reviewId:q.reviewId,confirmName:route.hostname}).expect(403);});
integration('engine apply is reviewed, conditional and read back before confirmation',async t=>{const x=await setup(t);await x.draft();const p=(await x.agent.post('/gateway/apply/preview').send({}).expect(200)).body;assert.equal(x.mutations(),0);const r=await x.agent.post('/gateway/apply').send({reviewId:p.reviewId,confirmName:'APPLY'}).expect(200);assert.equal(r.body.status,'succeeded');assert.equal(x.mutations(),1);const s=(await x.agent.get('/gateway').expect(200)).body;assert.equal(s.engine.status,'connected');assert.equal(s.draftChanges,false);assert.equal(s.operations.length,1);await x.agent.post('/gateway/apply').send({reviewId:p.reviewId,confirmName:'APPLY'}).expect(409);});
integration('external engine changes and draft changes invalidate engine apply reviews',async t=>{const x=await setup(t);await x.draft();const p=(await x.agent.post('/gateway/apply/preview').send({}).expect(200)).body;await x.draft({...route,hostname:'other.example.com'});await x.agent.post('/gateway/apply').send({reviewId:p.reviewId,confirmName:'APPLY'}).expect(409);x.drift();await x.agent.post('/gateway/apply/preview').send({}).expect(409);assert.equal((await x.agent.get('/gateway')).body.engine.status,'drifted');assert.equal(x.mutations(),0);});
integration('failed engine load is marked for attention, preserves applied state and is not replayed',async t=>{const x=await setup(t);await x.draft();const p=(await x.agent.post('/gateway/apply/preview').send({}).expect(200)).body;x.reject();const r=await x.agent.post('/gateway/apply').send({reviewId:p.reviewId,confirmName:'APPLY'}).expect(200);assert.equal(r.body.status,'needs-attention');const s=(await x.agent.get('/gateway')).body;assert.equal(s.appliedRoutes.length,0);assert.equal(s.routes.length,1);assert.equal(s.operations[0].status,'needs-attention');await x.agent.get('/gateway');assert.equal(x.mutations(),1);});
integration('a lost successful apply reply can be confirmed through exact readback',async t=>{const x=await setup(t);await x.draft();const p=(await x.agent.post('/gateway/apply/preview').send({}).expect(200)).body;x.lost();const r=await x.agent.post('/gateway/apply').send({reviewId:p.reviewId,confirmName:'APPLY'}).expect(200);assert.equal(r.body.status,'succeeded');assert.equal(x.mutations(),1);});
integration('removal and history restoration change drafts only and preserve recoverable revisions',async t=>{const x=await setup(t),r=await x.draft();const original=(await x.agent.get('/gateway')).body.history[0].id;const p=(await x.agent.post('/gateway/routes/preview').send({action:'remove',id:r.id}).expect(200)).body;await x.agent.post('/gateway/routes/apply').send({reviewId:p.reviewId,confirmName:r.hostname}).expect(200);assert.equal((await x.agent.get('/gateway')).body.routes.length,0);const q=(await x.agent.post('/gateway/routes/preview').send({action:'restore',historyId:original}).expect(200)).body;await x.agent.post('/gateway/routes/apply').send({reviewId:q.reviewId}).expect(200);assert.equal((await x.agent.get('/gateway')).body.routes.length,1);assert.equal(x.mutations(),0);});
integration('restart marks a pending apply uncertain and never replays it',async t=>{const x=await setup(t);await x.gateway.ready;const dir=join(x.dir,'restarted');await (await import('node:fs/promises')).mkdir(dir);await writeFile(join(dir,'gateway.json'),JSON.stringify({version:1,routes:[],appliedRoutes:[],history:[],operations:[],pending:{id:'op',status:'running',version:1}}));let calls=0;const g=createGateway({dataDir:dir,adminUrl:'http://engine.test:2019',fetcher:async()=>{calls++;throw Error('offline');}});await g.ready;const s=await g._read();assert.equal(s.pending,null);assert.equal(s.operations[0].status,'needs-attention');assert.equal(calls,0);});
integration('route checks cannot probe unapplied or disabled backends and take no caller-supplied options',async t=>{const x=await setup(t),r=await x.draft();await x.agent.post('/gateway/routes/'+r.id+'/check').send({}).expect(409);await x.agent.post('/gateway/routes/'+r.id+'/check').send({path:'/private',address:'127.0.0.1'}).expect(400);await x.agent.post('/gateway/routes/missing/check').send({}).expect(409);});
integration('route review is bound to the exact session object',async t=>{const x=await setup(t);const p=(await x.agent.post('/gateway/routes/preview').send({action:'save',route}).expect(200)).body;const express=(await import('express')).default,other=express();other.use(express.json());other.use((req,res,next)=>{req.dashboard={...x.session};next();});other.use('/gateway',x.gateway.router);other.use((e,req,res,next)=>res.status(e.statusCode||502).json({error:e.message}));await request(other).post('/gateway/routes/apply').send({reviewId:p.reviewId,confirmName:route.hostname}).expect(409);});
integration('engine inspection reconciles only a known configuration without mutating traffic',async t=>{const x=await setup(t);await x.draft();const p=(await x.agent.post('/gateway/reconcile/preview').send({}).expect(200)).body;assert.equal(p.routes.length,0);await x.agent.post('/gateway/reconcile').send({reviewId:p.reviewId,confirmName:'RECONCILE'}).expect(200);assert.equal(x.mutations(),0);assert.equal((await x.agent.get('/gateway')).body.operations[0].status,'reconciled');x.drift();await x.agent.post('/gateway/reconcile/preview').send({}).expect(409);assert.equal(x.mutations(),0);});

integration('connection checks use only the saved Host, forward no credentials and do not follow redirects',async t=>{
 const http=await import('node:http');let calls=0,headers;
 const server=http.createServer((req,res)=>{calls++;headers=req.headers;res.writeHead(302,{Location:'http://169.254.169.254/private'});res.end();});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const x=await setup(t,{httpUrl:'http://127.0.0.1:'+server.address().port}),route=await x.draft();
 const review=(await x.agent.post('/gateway/apply/preview').send({}).expect(200)).body;
 await x.agent.post('/gateway/apply').send({reviewId:review.reviewId,confirmName:'APPLY'}).expect(200);
 const result=await x.agent.post('/gateway/routes/'+route.id+'/check').set('Cookie','secret=private').set('Authorization','Bearer private').send({}).expect(200);
 assert.equal(result.body.httpStatus,302);assert.equal(calls,1);assert.equal(headers.host,route.hostname);assert.equal(headers.cookie,undefined);assert.equal(headers.authorization,undefined);
});

integration('private CA trust is scoped to private HTTPS; public HTTPS retains system trust and verification',()=>{
 const pem='synthetic private CA';const internal=gatewayTLSOptions({...route,tls:'internal'},pem);
 assert.equal(internal.rejectUnauthorized,true);assert.equal(internal.servername,route.hostname);assert.ok(internal.ca.includes(pem));
 for(const tls of ['public','http']){const options=gatewayTLSOptions({...route,tls},pem);assert.equal(options.ca,undefined);assert.equal(options.rejectUnauthorized,true);}
});
integration('invalid LAN endpoint configuration is refused before startup',()=>{
 for(const lanAddress of ['8.8.8.8','127.0.0.1','192.168.1.181:80'])assert.throws(()=>createGateway({dataDir:tmpdir(),lanAddress}),/private IPv4/);
});
integration('a noncertificate CA file is rejected without modifying trust or applying configuration',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'gateway-ca-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));const caFile=join(dir,'invalid.pem');await writeFile(caFile,'not a certificate');
 const g=createGateway({dataDir:dir,caFile});await assert.rejects(g.ready,/PEM CA certificate/);
});


integration('DNS provider leaves private and HTTP compilation unchanged and never embeds a token',()=>{
 const routes=[{...route,tls:'internal'},{...route,hostname:'other.example.com'}];
 assert.equal(gatewayCaddyfile(routes),gatewayCaddyfile(routes,undefined,'example.com'));
 const publicFile=gatewayCaddyfile([{...route,tls:'public'}],undefined,'example.com');
 assert.ok(publicFile.includes('dns cloudflare {env.CLOUDFLARE_API_TOKEN}'));
 assert.ok(!gatewayCaddyfile(routes,undefined,'example.com').includes('CLOUDFLARE_API_TOKEN'));
});
integration('DNS zone rejects injection and public names outside its exact suffix',()=>{
 for(const zone of ['example.com\nadmin off','*.example.com','https://example.com','EXAMPLE.COM'])assert.throws(()=>gatewayCaddyfile([],undefined,zone));
 for(const hostname of ['example.com.evil.test','badexample.com','other.test'])assert.throws(()=>gatewayCaddyfile([{...route,hostname,tls:'public'}],undefined,'example.com'));
 assert.ok(gatewayCaddyfile([{...route,hostname:'example.com',tls:'public'}],undefined,'example.com').includes('dns cloudflare'));
});
integration('invalid configured DNS zone is rejected before Gateway starts',()=>{
 assert.throws(()=>createGateway({dataDir:tmpdir(),dnsZone:'bad.example\nadmin off'}),/DNS zone/);
});


integration('redirect is opt-in and rejects HTTP-only routes or nonboolean values',()=>{
 assert.deepEqual(validateRoute({...route,id:'fixed',redirectHTTP:false}),validateRoute({...route,id:'fixed'}));
 assert.throws(()=>validateRoute({...route,redirectHTTP:true}),/HTTPS route/);
 for(const redirectHTTP of ['true',1,null])assert.throws(()=>validateRoute({...route,tls:'public',redirectHTTP}),/enabled or disabled/);
 const httpsRoute=validateRoute({...route,tls:'public',redirectHTTP:true});
 const text=gatewayCaddyfile([httpsRoute]);
 assert.ok(text.includes('http://app.example.com {\n redir https://app.example.com{uri} 308'));
 assert.ok(!text.includes('https://app.example.com:8443'));
 assert.ok(!gatewayCaddyfile([{...httpsRoute,enabled:false}]).includes('\n redir '));
 assert.ok(!gatewayCaddyfile([{...route,tls:'public'}]).includes('\n redir '));
});
integration('redirect review and history retain the option without changing traffic until apply',async t=>{
 const x=await setup(t),r=await x.draft({...route,tls:'internal',redirectHTTP:true});
 assert.equal(x.mutations(),0);
 const review=(await x.agent.post('/gateway/apply/preview').send({}).expect(200)).body;
 await x.agent.post('/gateway/apply').send({reviewId:review.reviewId,confirmName:'APPLY'}).expect(200);
 assert.ok(x.config().source.includes('redir https://app.example.com{uri} 308'));
 const state=(await x.agent.get('/gateway').expect(200)).body;
 assert.equal(state.appliedRoutes[0].redirectHTTP,true);
 const off=(await x.agent.post('/gateway/routes/preview').send({action:'save',route:{...r,redirectHTTP:false}}).expect(200)).body;
 await x.agent.post('/gateway/routes/apply').send({reviewId:off.reviewId,confirmName:r.hostname}).expect(200);
 assert.equal((await x.agent.get('/gateway')).body.draftChanges,true);
 assert.ok(x.config().source.includes('\n redir '));
});


integration('HTTPS backend validation requires a certificate name and rejects bypass fields or ambiguous settings',()=>{
 const https={...route,backendProtocol:'https',backendTLSName:'backend.example.test',backendTrust:'system'};
 assert.equal(validateRoute(https).backendProtocol,'https');
 assert.deepEqual(validateRoute({...route,id:'fixed',backendProtocol:'http'}),validateRoute({...route,id:'fixed'}));
 for(const patch of [{backendProtocol:false},{backendProtocol:'ftp'},{backendProtocol:'https',backendTLSName:''},{backendProtocol:'https',backendTLSName:'backend.example.test\nadmin off'},{backendProtocol:'https',backendTLSName:123},{backendTLSName:'backend.example.test'},{backendTrust:'private'},{backendProtocol:'https',backendTLSName:'backend.example.test',insecureSkipVerify:true}])assert.throws(()=>validateRoute({...route,...patch}));
 const config=gatewayCaddyfile([validateRoute(https)]);
 assert.ok(config.includes('reverse_proxy https://192.168.1.50:8080'));
 assert.ok(config.includes('tls_server_name backend.example.test'));
 assert.ok(config.includes('header_up Host app.example.com'));
 assert.ok(!config.includes('tls_insecure_skip_verify'));
 assert.ok(!config.includes('tls_trust_pool'));
});
integration('pinned backend trust is scoped to the exact endpoint and certificate identity',()=>{
 const profile={id:'private-backend',address:'192.168.1.50',port:8080,tlsName:'backend.example.test',pemPath:'/etc/anvilonix-backend-trust/backend.crt'};
 const r=validateRoute({...route,backendProtocol:'https',backendTLSName:profile.tlsName,backendTrust:profile.id});
 assert.throws(()=>gatewayCaddyfile([r]),/trust profile/);
 for(const patch of [{address:'192.168.1.51'},{port:8443},{backendTLSName:'other.example.test'},{backendTrust:'missing'}])assert.throws(()=>gatewayCaddyfile([{...r,...patch}],undefined,undefined,[profile]),/trust profile/);
 assert.ok(gatewayCaddyfile([r],undefined,undefined,[profile]).includes('tls_trust_pool file /etc/anvilonix-backend-trust/backend.crt'));
});
integration('unconfigured backend trust references fail during draft review without saving a route',async t=>{
 const x=await setup(t);await x.agent.post('/gateway/routes/preview').send({action:'save',route:{...route,backendProtocol:'https',backendTLSName:'backend.example.test',backendTrust:'missing'}}).expect(400);
 assert.equal((await x.agent.get('/gateway')).body.routes.length,0);assert.equal(x.mutations(),0);
});
integration('invalid operator trust inventory fails startup before contacting an engine',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'backend-trust-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'profiles.json');await writeFile(file,JSON.stringify([{id:'bad',label:'Bad',pemPath:'/etc/passwd'}]));let calls=0;
 const g=createGateway({dataDir:dir,backendTrustFile:file,fetcher:async()=>{calls++;throw Error('unexpected')}});await assert.rejects(g.ready,/backend trust/);assert.equal(calls,0);
});

integration('versioned request policy rejects arbitrary input and preserves legacy route shape',()=>{
 for(const securityPolicy of [true,'custom','npm-basic-v1\nadmin off',{}])assert.throws(()=>validateRoute({...route,securityPolicy}));
 const a=validateRoute({...route,id:'same'});assert.deepEqual(validateRoute({...route,id:'same',securityPolicy:'none'}),a);
 assert.equal(validateRoute({...route,securityPolicy:'npm-basic-v1'}).securityPolicy,'npm-basic-v1');
 assert.ok(!gatewayCaddyfile([route]).includes('blocked_query'));
});
integration('security policy precedes proxy and explicit redirect and is absent from disabled routes',()=>{
 const r=validateRoute({...route,tls:'public',redirectHTTP:true,securityPolicy:'npm-basic-v1'});
 const c=gatewayCaddyfile([r]);assert.equal(c.split('respond @blocked_query').length-1,2);
 assert.ok(c.indexOf('respond @blocked_query')<c.indexOf('reverse_proxy'));
 const h=c.slice(c.indexOf('http://app.example.com'));assert.ok(h.includes('route {'));assert.ok(h.indexOf('respond @blocked_query')<h.indexOf('redir https://'));
 assert.ok(!gatewayCaddyfile([{...r,enabled:false}]).includes('blocked_query'));
});
integration('policy changes are reviewed draft changes and do not touch traffic until apply',async t=>{
 const x=await setup(t);await x.draft({...route,securityPolicy:'npm-basic-v1'});assert.equal(x.mutations(),0);
 const p=(await x.agent.post('/gateway/apply/preview').send({}).expect(200)).body;
 await x.agent.post('/gateway/apply').send({reviewId:p.reviewId,confirmName:'APPLY'}).expect(200);
 assert.ok(x.config().source.includes('blocked_query'));
});

integration('HTTPS scheme compatibility header is fixed and only allowed for HTTPS clients',()=>{
 for(const httpsSchemeHeader of ['https',{},1])assert.throws(()=>validateRoute({...route,httpsSchemeHeader}));
 assert.throws(()=>validateRoute({...route,httpsSchemeHeader:true}),/HTTPS client/);
 for(const tls of ['public','internal']){const r=validateRoute({...route,tls,httpsSchemeHeader:true});assert.equal(r.httpsSchemeHeader,true);assert.ok(gatewayCaddyfile([r]).includes('header_up X-Forwarded-Scheme https'));}
});
integration('omitted or disabled compatibility header preserves historical compilation and route shape',()=>{
 const a=validateRoute({...route,id:'same'}),b=validateRoute({...route,id:'same',httpsSchemeHeader:false});assert.deepEqual(a,b);assert.equal(gatewayCaddyfile([a]),gatewayCaddyfile([b]));assert.ok(!gatewayCaddyfile([a]).includes('X-Forwarded-Scheme'));
});

integration('Access routes require public HTTPS and reject arbitrary profile inputs',()=>{
 for(const accessProfile of [true,'none','bad\nheader',{}])assert.throws(()=>validateRoute({...route,accessProfile}));
 assert.throws(()=>validateRoute({...route,accessProfile:'longhorn'}),/public HTTPS/);
 assert.equal(validateRoute({...route,tls:'public',accessProfile:'longhorn'}).accessProfile,'longhorn');
});
integration('Access compiler binds hostname and endpoint and cannot omit protection for a protected hostname',()=>{
 const p={id:'longhorn',hostname:route.hostname,address:route.address,port:route.port},r=validateRoute({...route,tls:'public',accessProfile:p.id});
 const c=gatewayCaddyfile([r],undefined,undefined,[],[p]);assert.ok(c.includes('forward_auth 127.0.0.1:8099'));assert.ok(c.includes('header_up X-Forwarded-Host app.example.com'));assert.ok(c.includes('header_up -Cf-Access-Jwt-Assertion'));
 for(const patch of [{hostname:'other.example.com'},{address:'192.168.1.51'},{port:8081}])assert.throws(()=>gatewayCaddyfile([{...r,...patch}],undefined,undefined,[],[p]),/exact hostname/);
 assert.throws(()=>gatewayCaddyfile([{...r,accessProfile:undefined}],undefined,undefined,[],[p]),/requires/);
 assert.throws(()=>gatewayCaddyfile([r]),/exact hostname/);assert.ok(!gatewayCaddyfile([route]).includes('forward_auth'));
});
integration('unconfigured Access profile is refused during draft review without traffic changes',async t=>{const x=await setup(t);await x.agent.post('/gateway/routes/preview').send({action:'save',route:{...route,tls:'public',accessProfile:'longhorn'}}).expect(400);assert.equal(x.mutations(),0);assert.equal((await x.agent.get('/gateway')).body.routes.length,0);});
integration('invalid Access operator inventory fails startup before engine calls',async t=>{const dir=await mkdtemp(join(tmpdir(),'gateway-access-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));const file=join(dir,'access.json');await writeFile(file,JSON.stringify([{id:'unsafe',issuer:'http://evil.test'}]));let calls=0;const g=createGateway({dataDir:dir,accessProfilesFile:file,fetcher:()=>{calls++;throw Error('unexpected');}});await assert.rejects(g.ready,/Invalid Access/);assert.equal(calls,0);});

integration('new stores use TCP protocols while legacy stores stay recognizable until reviewed migration',async t=>{
 assert.ok(gatewayCaddyfile([route]).includes('protocols h1 h2'));assert.ok(!gatewayCaddyfile([route],undefined,'',[],[],false).includes('protocols h1 h2'));
 assert.throws(()=>gatewayCaddyfile([],undefined,'',[],[],'false'),/protocol policy/);
 const fresh=await setup(t),old=await setup(t,{legacy:true});assert.equal((await fresh.agent.get('/gateway')).body.engine.http3Disabled,true);
 const s=(await old.agent.get('/gateway')).body;assert.equal(s.engine.status,'connected');assert.equal(s.engine.http3Disabled,false);assert.equal(old.mutations(),0);
});
integration('reviewed protocol change keeps routes and only persists after confirmed apply',async t=>{
 const x=await setup(t,{legacy:true});await x.draft();
 const normal=(await x.agent.post('/gateway/apply/preview').send({}).expect(200)).body;assert.equal(normal.http3Disabled,false);
 const p=(await x.agent.post('/gateway/apply/preview').send({disableHTTP3:true}).expect(200)).body;assert.equal(p.http3Disabled,true);assert.equal(x.mutations(),0);assert.equal((await x.agent.get('/gateway')).body.engine.http3Disabled,false);
 await x.agent.post('/gateway/apply').send({reviewId:p.reviewId,confirmName:'APPLY'}).expect(200);
 const s=(await x.agent.get('/gateway')).body;assert.equal(s.engine.http3Disabled,true);assert.equal(s.engine.status,'connected');assert.equal(s.routes.length,1);assert.ok(x.config().source.includes('protocols h1 h2'));
 for(const disableHTTP3 of [false,'true',1])await x.agent.post('/gateway/apply/preview').send({disableHTTP3}).expect(400);
});
integration('failed protocol load retains legacy policy and lost replies are resolved by readback',async t=>{
 const x=await setup(t,{legacy:true});const p=(await x.agent.post('/gateway/apply/preview').send({disableHTTP3:true})).body;x.reject();
 const r=await x.agent.post('/gateway/apply').send({reviewId:p.reviewId,confirmName:'APPLY'}).expect(200);assert.equal(r.body.status,'needs-attention');assert.equal((await x.agent.get('/gateway')).body.engine.http3Disabled,false);
 const y=await setup(t,{legacy:true});const q=(await y.agent.post('/gateway/apply/preview').send({disableHTTP3:true})).body;y.lost();
 const ok=await y.agent.post('/gateway/apply').send({reviewId:q.reviewId,confirmName:'APPLY'}).expect(200);assert.equal(ok.body.status,'succeeded');assert.equal((await y.agent.get('/gateway')).body.engine.http3Disabled,true);
});
integration('interrupted protocol apply reconciles only its recorded exact configuration without replay',async t=>{
 const x=await setup(t,{legacy:true});await x.draft();const p=(await x.agent.post('/gateway/apply/preview').send({disableHTTP3:true})).body;
 await x.agent.post('/gateway/apply').send({reviewId:p.reviewId,confirmName:'APPLY'}).expect(200);
 const path=join(x.dir,'test-engine','gateway.json'),s=JSON.parse(await readFile(path,'utf8'));s.http3Disabled=false;s.appliedRoutes=[];s.pending={...s.operations.pop(),status:'running'};await writeFile(path,JSON.stringify(s));
 const g=createGateway({dataDir:join(x.dir,'test-engine'),adminUrl:'http://engine.test:2019',fetcher:x.fetcher,clock:()=>1000});await g.ready;assert.equal(x.mutations(),1);
 const express=(await import('express')).default,app=express();app.use(express.json(),(req,res,next)=>{req.dashboard=x.session;next();});app.use('/gateway',g.router);app.use((e,req,res,next)=>res.status(e.statusCode||500).json({error:e.message}));const a=request(app);
 const r=(await a.post('/gateway/reconcile/preview').send({}).expect(200)).body;assert.equal(r.http3Disabled,true);
 await a.post('/gateway/reconcile').send({reviewId:r.reviewId,confirmName:'RECONCILE'}).expect(200);assert.equal(x.mutations(),1);assert.equal((await a.get('/gateway')).body.engine.status,'connected');
 x.drift();await a.post('/gateway/reconcile/preview').send({}).expect(409);assert.equal(x.mutations(),1);
});


integration('repeated TLS checks expose verified certificate expiry without reusing TLS sessions',async t=>{
 const {execFileSync}=await import('node:child_process');
 const dir=await mkdtemp(join(tmpdir(),'gateway-tls-check-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const key=join(dir,'key.pem'),cert=join(dir,'cert.pem');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','2','-subj','/CN=app.example.com','-addext','subjectAltName=DNS:app.example.com','-addext','basicConstraints=critical,CA:TRUE'],{stdio:'ignore'});
 const https=await import('node:https');const reused=[];
 const server=https.createServer({key:await readFile(key),cert:await readFile(cert)},(req,res)=>{reused.push(req.socket.isSessionReused());res.end('ok');});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
 const x=await setup(t,{httpsUrl:'https://127.0.0.1:'+server.address().port,caFile:cert});
 const r=await x.draft({...route,tls:'internal'});
 const review=(await x.agent.post('/gateway/apply/preview').send({}).expect(200)).body;
 await x.agent.post('/gateway/apply').send({reviewId:review.reviewId,confirmName:'APPLY'}).expect(200);
 for(let i=0;i<3;i++){
  const result=(await x.agent.post('/gateway/routes/'+r.id+'/check').send({}).expect(200)).body;
  assert.equal(result.status,'responding');assert.equal(result.certificate.verified,true);
  assert.ok(Number.isFinite(Date.parse(result.certificate.expiresAt)));
 }
 assert.deepEqual(reused,[false,false,false]);
 assert.equal(gatewayTLSOptions({...route,tls:'public'}).agent,false);
});
