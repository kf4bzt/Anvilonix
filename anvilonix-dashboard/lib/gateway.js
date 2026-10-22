import {validateProfiles as validateAccessProfiles} from './gatewayAccess.js';
import {gatewaySecurityRules} from './gatewayPolicy.js';
import http from 'node:http';
import https from 'node:https';
import {Router} from 'express';
import {readFile,writeFile,rename,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID,createHash,X509Certificate} from 'node:crypto';
import {rootCertificates} from 'node:tls';
import {isIP} from 'node:net';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const hash=value=>createHash('sha256').update(JSON.stringify(canonical(value))??'undefined').digest('hex');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export function privateIPv4(value){if(typeof value!=='string'||isIP(value)!==4)return false;const [a,b]=value.split('.').map(Number);return a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168);}
export function gatewayTLSOptions(route,privateCA){
  // Do not reuse sockets or TLS sessions: resumed connections may omit peer certificate details.
  return {agent:false,servername:route.hostname,rejectUnauthorized:true,ca:route.tls==='internal'&&privateCA?[...rootCertificates,privateCA]:undefined};
}
export function validateRoute(input){
  if(!input||Object.keys(input).some(k=>!['id','hostname','address','port','tls','enabled','serverId','instanceName','redirectHTTP','backendProtocol','backendTLSName','backendTrust','securityPolicy','httpsSchemeHeader','accessProfile'].includes(k)))fail('Unsupported route fields');
  const hostname=String(input.hostname||'').toLowerCase();
  if(hostname.length>253||!hostname.includes('.')||!hostname.split('.').every(p=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))||isIP(hostname))fail('Use an exact DNS hostname, without a scheme, path or wildcard');
  if(!privateIPv4(input.address))fail('Backend must be a private IPv4 address');
  if(!Number.isInteger(input.port)||input.port<1||input.port>65535||input.port===2019)fail('Use a service port from 1–65535; the gateway administration port is excluded');
  if(!['http','internal','public'].includes(input.tls)||typeof input.enabled!=='boolean')fail('Choose HTTP, private HTTPS or public HTTPS and an enabled state');
  if(input.redirectHTTP!==undefined&&typeof input.redirectHTTP!=='boolean')fail('HTTP redirect must be enabled or disabled');
  if(input.redirectHTTP&&input.tls==='http')fail('HTTP redirects require a private or public HTTPS route');
  const backendProtocol=input.backendProtocol===undefined?'http':input.backendProtocol,backendTLSName=input.backendTLSName===undefined?'':input.backendTLSName,backendTrust=input.backendTrust===undefined?'system':input.backendTrust;
  if(!['http','https'].includes(backendProtocol))fail('Choose HTTP or HTTPS for the backend');
  if(typeof backendTLSName!=='string')fail('Backend certificate hostname must be text');
  if(backendProtocol==='https'&&(!backendTLSName.includes('.')||backendTLSName.length>253||!backendTLSName.split('.').every(p=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))))fail('HTTPS backend needs an exact lowercase certificate hostname');
  if(typeof backendTrust!=='string'||!/^system$|^[a-z][a-z0-9-]{0,39}$/.test(backendTrust))fail('Choose a configured backend trust profile');
  if(backendProtocol==='http'&&(backendTLSName||backendTrust!=='system'))fail('Backend certificate settings require HTTPS');
  if(input.securityPolicy!==undefined&&!['none','npm-basic-v1'].includes(input.securityPolicy))fail('Choose a supported Gateway security policy');
  if(input.httpsSchemeHeader!==undefined&&typeof input.httpsSchemeHeader!=='boolean')fail('HTTPS compatibility header must be enabled or disabled');
  if(input.httpsSchemeHeader&&input.tls==='http')fail('HTTPS compatibility header requires an HTTPS client route');
  if(input.accessProfile!==undefined&&(typeof input.accessProfile!=='string'||!/^([a-z][a-z0-9-]{0,39})$/.test(input.accessProfile)||input.accessProfile==='none'))fail('Choose an operator-configured Access profile');
  if(input.accessProfile&&input.tls!=='public')fail('Access protection requires a public HTTPS client route');
  const serverId=input.serverId||'',instanceName=input.instanceName||'';
  if(typeof serverId!=='string'||serverId.length>128||typeof instanceName!=='string'||instanceName.length>128||!!serverId!==!!instanceName)fail('Select both connection and instance, or leave both unset');
  if(input.tls==='public'&&(/\.(test|localhost|local|invalid|internal)$/.test(hostname)))fail('Public HTTPS requires a publicly registered DNS name');
  return {id:input.id||randomUUID(),hostname,address:input.address,port:input.port,tls:input.tls,enabled:input.enabled,serverId,instanceName,...(input.accessProfile?{accessProfile:input.accessProfile}:{}),...(input.httpsSchemeHeader?{httpsSchemeHeader:true}:{}),...(input.securityPolicy==='npm-basic-v1'?{securityPolicy:input.securityPolicy}:{}),...(input.redirectHTTP?{redirectHTTP:true}:{}),...(backendProtocol==='https'?{backendProtocol,backendTLSName,backendTrust}:{})};
}
export function gatewayCaddyfile(routes,adminOrigin='http://gateway-admin.anvilonix-gateway.svc.cluster.local:2019',dnsZone='',backendTrustProfiles=[],accessProfiles=[],http3Disabled=true){
  if(typeof http3Disabled!=='boolean')throw Error('Invalid Gateway protocol policy');
  if(dnsZone&&(!dnsZone.includes('.')||dnsZone.length>253||!dnsZone.split('.').every(p=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p))))throw Error('Gateway DNS zone must be an exact lowercase DNS name');
  for(const r of routes.filter(r=>r.enabled&&r.tls==='public'))if(dnsZone&&r.hostname!==dnsZone&&!r.hostname.endsWith('.'+dnsZone))fail('Public HTTPS hostname is outside the configured Gateway DNS zone');
  for(const r of routes.filter(r=>r.enabled&&r.backendProtocol==='https'&&r.backendTrust!=='system')){
    const p=backendTrustProfiles.find(p=>p.id===r.backendTrust);
    if(!p||p.address!==r.address||p.port!==r.port||p.tlsName!==r.backendTLSName)fail('Backend trust profile does not match the exact address, port and certificate hostname');
  }
  for(const r of routes.filter(r=>r.enabled)){const p=accessProfiles.find(p=>p.hostname===r.hostname);if(p&&r.accessProfile!==p.id)fail('This hostname requires its configured Access profile');}
  for(const r of routes.filter(r=>r.enabled&&r.accessProfile)){const p=accessProfiles.find(p=>p.id===r.accessProfile);if(!p||p.hostname!==r.hostname||p.address!==r.address||p.port!==r.port)fail('Access profile does not match the exact hostname and backend');}
  return `{\n admin :2019 {\n  origins ${adminOrigin}\n  enforce_origin\n }\n`+(http3Disabled?' servers {\n  protocols h1 h2\n }\n':'')+' http_port 8080\n https_port 8443\n auto_https disable_redirects\n skip_install_trust\n}\n:8080 {\n respond "No matching Anvilonix Gateway route" 404\n}\n'+routes.filter(r=>r.enabled).map(r=>`${r.tls==='http'?'http':'https'}://${r.hostname} {\n${r.tls==='internal'?' tls internal\n':r.tls==='public'&&dnsZone?' tls {\n  dns cloudflare {env.CLOUDFLARE_API_TOKEN}\n }\n':''}${gatewaySecurityRules(r)}${r.accessProfile?` forward_auth 127.0.0.1:8099 {\n  uri /verify/${r.accessProfile}\n  header_up X-Forwarded-Host ${r.hostname}\n  transport http {\n   dial_timeout 1s\n   response_header_timeout 5s\n  }\n }\n`:''} reverse_proxy ${r.backendProtocol==='https'?'https':'http'}://${r.address}:${r.port} {\n${r.accessProfile?'  header_up -Cf-Access-Jwt-Assertion\n  header_up -Cf-Access-Authenticated-User-Email\n':''}${r.httpsSchemeHeader?'  header_up X-Forwarded-Scheme https\n':''}${r.backendProtocol==='https'?`  header_up Host ${r.hostname}\n`:''}  transport http {\n${r.backendProtocol==='https'?`   tls_server_name ${r.backendTLSName}\n${r.backendTrust!=='system'?`   tls_trust_pool file ${backendTrustProfiles.find(p=>p.id===r.backendTrust).pemPath}\n`:''}`:''}   dial_timeout 5s\n   response_header_timeout 15s\n  }\n }\n}\n`).join('')+routes.filter(r=>r.enabled&&r.redirectHTTP&&r.tls!=='http').map(r=>`http://${r.hostname} {\n${r.securityPolicy?` route {\n${gatewaySecurityRules(r)} redir https://${r.hostname}{uri} 308\n }\n`:` redir https://${r.hostname}{uri} 308\n`}}\n`).join('');
}
export function createGateway({dataDir,adminUrl,httpUrl,httpsUrl,caFile,lanAddress,dnsZone,backendTrustFile,accessProfilesFile,clock=Date.now,fetcher=fetch}){
  gatewayCaddyfile([],undefined,dnsZone);
  const router=Router(),file=join(dataDir,'gateway.json'),reviews=new Map();let queue=Promise.resolve();
  let configured=false,url,extraCA,backendTrustProfiles=[],accessProfiles=[];
  if(lanAddress&&!privateIPv4(lanAddress))throw Error('GATEWAY_LAN_ADDRESS must be a private IPv4 address');
  if(adminUrl){url=new URL(adminUrl);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('GATEWAY_ADMIN_URL must be a private administration origin');configured=true;}
  const empty=()=>({version:0,routes:[],appliedRoutes:[],history:[],operations:[],pending:null,http3Disabled:true});
  async function read(){try{const s=JSON.parse(await readFile(file,'utf8'));if((s.http3Disabled!==undefined&&typeof s.http3Disabled!=='boolean')||!Number.isInteger(s.version)||!['routes','appliedRoutes','history','operations'].every(k=>Array.isArray(s[k])))throw Error('Invalid gateway store');return s;}catch(e){if(e.code==='ENOENT')return empty();throw e;}}
  async function save(s){await mkdir(dataDir,{recursive:true});await writeFile(file+'.tmp',JSON.stringify(s,null,2),{mode:0o600});await rename(file+'.tmp',file);}
  function lock(fn){const work=queue.then(fn);queue=work.catch(()=>{});return work;}
  const ready=lock(async()=>{if(accessProfilesFile){const raw=await readFile(accessProfilesFile,'utf8');if(raw.length>65536)throw Error('Access inventory too large');accessProfiles=validateAccessProfiles(JSON.parse(raw));}if(backendTrustFile){
    const records=JSON.parse(await readFile(backendTrustFile,'utf8'));
    if(!Array.isArray(records)||records.length>20)throw Error('Invalid backend trust profile inventory');
    const ids=new Set();
    for(const p of records){
      if(!p||Object.keys(p).some(k=>!['id','label','address','port','tlsName','pemPath','fingerprint256'].includes(k))||typeof p.id!=='string'||!/^([a-z][a-z0-9-]{0,39})$/.test(p.id)||p.id==='system'||ids.has(p.id)||typeof p.label!=='string'||p.label.length>80||!/^\/etc\/anvilonix-backend-trust\/[a-z0-9-]+\.crt$/.test(p.pemPath))throw Error('Invalid backend trust profile');
      validateRoute({hostname:'profile.example.test',address:p.address,port:p.port,tls:'http',enabled:true,backendProtocol:'https',backendTLSName:p.tlsName,backendTrust:p.id});
      const pem=await readFile(p.pemPath,'utf8');if(pem.length>65536)throw Error('Backend certificate exceeds review bound');
      const cert=new X509Certificate(pem);
      if(cert.fingerprint256!==p.fingerprint256||!cert.checkHost(p.tlsName)||!cert.verify(cert.publicKey)||Date.parse(cert.validTo)<=clock())throw Error('Pinned backend certificate identity or expiry mismatch');
      ids.add(p.id);backendTrustProfiles.push(p);
    }
  }if(caFile){const pem=await readFile(caFile,'utf8');if(pem.length>65536||!pem.startsWith('-----BEGIN CERTIFICATE-----')||!new X509Certificate(pem).ca)throw Error('Gateway check CA must be a PEM CA certificate');extraCA=pem;}const s=await read();if(s.pending){s.operations.push({...s.pending,status:'needs-attention',message:'Dashboard restarted during apply. Inspect the engine before another apply; work was not replayed.'});s.pending=null;await save(s);}});
  async function engine(path,options={}){
    if(!configured)fail('Gateway engine is not configured',409);
    try{const r=await fetcher(new URL(path,url),{...options,headers:{...options.headers,Origin:url.origin},redirect:'error',signal:AbortSignal.timeout(15000)});const txt=await r.text();if(txt.length>2*1024*1024)throw Error('Response too large');if(!r.ok)fail(r.status===412?'Gateway configuration changed. Refresh and review again.':'Gateway rejected the request; previous configuration is retained.',r.status===412?409:502);return {data:txt?JSON.parse(txt):null,etag:r.headers.get('etag')};}catch(e){if(e.expose)throw e;fail('Gateway engine is unavailable or its response was unreadable',502);}
  }
  const adapt=async(routes,http3Disabled)=>{if(http3Disabled===undefined)http3Disabled=!!(await read()).http3Disabled;return (await engine('/adapt',{method:'POST',headers:{'Content-Type':'text/caddyfile'},body:gatewayCaddyfile(routes,url.origin,dnsZone,backendTrustProfiles,accessProfiles,http3Disabled)})).data.result;};
  async function overview(){await ready;const s=await read();let status=configured?'unavailable':'unconfigured',drift=null;
    if(configured)try{const live=await engine('/config/'),expected=await adapt(s.appliedRoutes);drift=hash(live.data)!==hash(expected);status=drift?'drifted':'connected';}catch{}
    return {version:s.version,routes:s.routes,appliedRoutes:s.appliedRoutes,history:s.history.slice(-30).reverse().map(h=>({id:h.id,at:h.at,username:h.username,count:h.routes.length})),operations:s.operations.slice(-20).reverse(),pending:!!s.pending,engine:{status,drift,http3Disabled:!!s.http3Disabled,lanAddress:lanAddress||null,httpPort:80,httpsPort:443,privateCATrusted:!!extraCA,dnsProvider:dnsZone?'cloudflare':null,dnsZone:dnsZone||null},draftChanges:hash(s.routes)!==hash(s.appliedRoutes),accessProfiles:accessProfiles.map(({id,label,hostname,address,port})=>({id,label,hostname,address,port})),backendTrustProfiles:backendTrustProfiles.map(({id,label,address,port,tlsName})=>({id,label,address,port,tlsName})),certificates:'Certificate issuance and public reachability are not verified by a configuration apply.'};
  }
  async function binding(session,route){
    if(!route.serverId)return null;
    const d=await session.control.request(`/api/servers/${encodeURIComponent(route.serverId)}/instances/${encodeURIComponent(route.instanceName)}`);
    if(d.name!==route.instanceName)fail('The selected instance identity changed',409);
    const uuid=d.config?.['volatile.uuid'];if(typeof uuid!=='string'||!uuid)fail('The selected instance has no verifiable UUID',409);
    return uuid;
  }
  const wrap=fn=>(req,res,next)=>Promise.resolve(ready).then(()=>fn(req,res)).catch(next);
  function ticket(session,value){for(const[id,r]of reviews)if(r.expires<=clock())reviews.delete(id);if(reviews.size>=1000)fail('Too many pending reviews',503);const id=randomUUID();reviews.set(id,{...value,session,expires:clock()+300000});return id;}
  function consume(req,kind){const r=reviews.get(req.body?.reviewId);if(!r||r.kind!==kind||r.session!==req.dashboard||r.expires<=clock())fail('Review expired or belongs to another session. Review again.',409);reviews.delete(req.body.reviewId);return r;}
  async function checkIdentity(session){if(session.revoked||session.expires<=clock())fail('Sign in again',401);const me=await session.control.request('/api/me');if(me.role!=='admin'||me.username!==session.user.username)fail('Administrator access is required',403);}
  router.get('/',wrap(async(req,res)=>res.json(await overview())));
  router.get('/history/:id',wrap(async(req,res)=>{const s=await read(),h=s.history.find(h=>h.id===req.params.id);if(!h)fail('Revision not found',404);res.json(h);}));
  router.post('/routes/preview',wrap(async(req,res)=>{
    const s=await read(),action=req.body?.action;let routes=structuredClone(s.routes),route,uuid=null;
    if(!['save','remove','restore'].includes(action))fail('Unsupported route action');
    if(s.pending)fail('An apply is pending; inspect it before editing',409);
    if(action==='restore'){const h=s.history.find(h=>h.id===req.body.historyId);if(!h)fail('Revision not found',404);routes=structuredClone(h.routes);}
    else if(action==='remove'){route=routes.find(r=>r.id===req.body.id);if(!route)fail('Route not found',404);routes=routes.filter(r=>r.id!==route.id);}
    else{route=validateRoute(req.body.route);gatewayCaddyfile([route],url?.origin,dnsZone,backendTrustProfiles,accessProfiles);if(!/^[a-f0-9-]{36}$/.test(route.id))fail('Invalid route identity');if(req.body.route.id&&!routes.some(r=>r.id===route.id))fail('Route not found',404);if(routes.some(r=>r.hostname===route.hostname&&r.id!==route.id))fail('That hostname already has a route',409);uuid=await binding(req.dashboard,route);routes=routes.filter(r=>r.id!==route.id).concat(route);}
    if(routes.length>100||s.history.length>=1000)fail('Gateway capacity reached; contact the administrator',409);
    res.json({reviewId:ticket(req.dashboard,{kind:'routes',version:s.version,routes,route,uuid,action}),action,route,routes,warnings:['This saves a draft. Traffic changes only after Review and apply.','Backend addresses must stay stable; instance links do not follow address changes.','HTTP backend traffic is unencrypted; use only on a trusted service network.']});
  }));
  router.post('/routes/apply',wrap(async(req,res)=>res.json(await lock(async()=>{
    const r=consume(req,'routes'),s=await read();await checkIdentity(req.dashboard);if(s.version!==r.version||s.pending)fail('Routes changed. Review again.',409);
    if(r.route&&req.body.confirmName!==r.route.hostname)fail('Confirm the route hostname');
    if(r.uuid&&r.uuid!==await binding(req.dashboard,r.route))fail('The instance was replaced. Review again.',409);
    if(!s.history.length)s.history.push({id:randomUUID(),at:new Date(clock()).toISOString(),username:req.dashboard.user.username,routes:structuredClone(s.routes)});
    s.routes=r.routes;s.version++;s.history.push({id:randomUUID(),at:new Date(clock()).toISOString(),username:req.dashboard.user.username,routes:structuredClone(s.routes)});await save(s);return {ok:true,version:s.version};
  }))));
  router.post('/routes/:id/check',wrap(async(req,res)=>{
    if(Object.keys(req.body||{}).length)fail('Connection checks take no options');
    const s=await read(),r=s.routes.find(r=>r.id===req.params.id);
    if(!r||!r.enabled||hash(s.appliedRoutes.find(a=>a.id===r.id))!==hash(r))fail('Apply and enable the current route before checking it',409);
    const target=r.tls==='http'?httpUrl:httpsUrl;if(!target)fail('Gateway connection-check endpoint is not configured',409);
    const endpoint=new URL(target);if(endpoint.protocol!==(r.tls==='http'?'http:':'https:')||endpoint.username||endpoint.password||endpoint.pathname!=='/'||endpoint.search||endpoint.hash)fail('Invalid gateway check endpoint',503);
    const live=await engine('/config/');if(hash(live.data)!==hash(await adapt(s.appliedRoutes)))fail('Engine configuration changed. Inspect it before checking.',409);
    const result=await new Promise(resolve=>{
      const transport=r.tls==='http'?http:https;
      const request=transport.get(endpoint,{headers:{Host:r.hostname},...gatewayTLSOptions(r,extraCA),timeout:7000,signal:AbortSignal.timeout(7000)},response=>{
        const certificate=response.socket?.getPeerCertificate?.();
        const result={status:response.statusCode>=200&&response.statusCode<400?'responding':'http-error',httpStatus:response.statusCode,checkedAt:new Date(clock()).toISOString(),message:'Gateway returned an HTTP response. This does not prove application readiness or public DNS routing.'};
        if(certificate?.valid_to)result.certificate={verified:true,expiresAt:new Date(certificate.valid_to).toISOString(),issuer:certificate.issuer?.CN||'Not reported',trust:r.tls==='internal'?'Gateway private CA':'System public CAs'};
        response.destroy();resolve(result);
      });
      request.on('timeout',()=>request.destroy());request.on('error',()=>resolve({status:'unavailable',checkedAt:new Date(clock()).toISOString(),message:r.tls==='internal'?'Connection or certificate verification failed. Private HTTPS requires trusting the Gateway CA; verification was not bypassed.':'Connection or certificate verification failed. Inspect the listener, backend and certificate configuration.'}));
    });
    if((await read()).version!==s.version)fail('Route changed during the check. Check again.',409);res.json(result);
  }));
  router.post('/reconcile/preview',wrap(async(req,res)=>{
    const s=await read();if(s.pending)fail('Wait for the pending apply before inspecting',409);
    const live=await engine('/config/'),draft=await adapt(s.routes),applied=await adapt(s.appliedRoutes),currentHash=hash(live.data);
    let routes,http3Disabled=!!s.http3Disabled;if(currentHash===hash(draft))routes=s.routes;else if(currentHash===hash(applied))routes=s.appliedRoutes;else{
      // Only a previously reviewed apply may supply a recovery policy/snapshot.
      for(const op of [...s.operations].reverse())if(op.desiredHash===currentHash&&typeof op.http3Disabled==='boolean'&&Array.isArray(op.desiredRoutes)&&currentHash===hash(await adapt(op.desiredRoutes,op.http3Disabled))){routes=op.desiredRoutes;http3Disabled=op.http3Disabled;break;}
      if(!routes)fail('Engine contains an unrecognized configuration. It will not be adopted or overwritten.',409);
    }
    res.json({reviewId:ticket(req.dashboard,{kind:'reconcile',version:s.version,currentHash,routes,http3Disabled}),routes,http3Disabled,warnings:['The engine exactly matches a known draft or applied configuration.','Confirming updates Dashboard records only. No traffic configuration is sent to Caddy.']});
  }));
  router.post('/reconcile',wrap(async(req,res)=>res.json(await lock(async()=>{
    const r=consume(req,'reconcile'),s=await read();await checkIdentity(req.dashboard);
    if(req.body.confirmName!=='RECONCILE'||s.version!==r.version||s.pending)fail('Confirm RECONCILE against the current version',409);
    if(hash((await engine('/config/')).data)!==r.currentHash)fail('Engine changed during inspection. Inspect again.',409);
    s.appliedRoutes=structuredClone(r.routes);s.http3Disabled=r.http3Disabled;s.version++;s.operations.push({id:randomUUID(),at:new Date(clock()).toISOString(),username:req.dashboard.user.username,version:s.version,status:'reconciled',message:'Engine matched a known configuration. Dashboard records reconciled without changing traffic.'});await save(s);return {status:'reconciled'};
  }))));
  router.post('/apply/preview',wrap(async(req,res)=>{
    const s=await read();if(s.pending)fail('An apply is pending. Inspect first.',409);
    if(req.body.disableHTTP3!==undefined&&req.body.disableHTTP3!==true)fail('Only disabling unsupported HTTP/3 is available');
    const http3Disabled=!!s.http3Disabled||req.body.disableHTTP3===true;
    const before=await engine('/config/'),expected=await adapt(s.appliedRoutes);if(!before.etag||hash(before.data)!==hash(expected))fail('Engine configuration differs from the last applied revision. Refusing to overwrite external changes.',409);
    const desired=await adapt(s.routes,http3Disabled);res.json({reviewId:ticket(req.dashboard,{kind:'engine',version:s.version,etag:before.etag,beforeHash:hash(before.data),desired,routes:s.routes,http3Disabled}),routes:s.routes,http3Disabled,warnings:[...(http3Disabled&&!s.http3Disabled?['Gateway will use HTTP/1.1 and HTTP/2. Unsupported HTTP/3 listeners and advertisements are disabled; no UDP or firewall ports are opened.']:[]),'Enabled routes become reachable wherever the gateway listener is exposed. DNS and firewall rules are not changed.','Public HTTPS attempts certificate issuance and renewal; DNS and challenge routing must be ready. Private HTTPS requires trusting the gateway CA.','Applying configuration does not verify application readiness, certificate issuance or external reachability.']});
  }));
  router.post('/apply',wrap(async(req,res)=>res.json(await lock(async()=>{
    const r=consume(req,'engine'),s=await read();await checkIdentity(req.dashboard);
    if(req.body.confirmName!=='APPLY'||s.version!==r.version||s.pending)fail('Confirm APPLY against the current draft revision',409);
    const current=await engine('/config/');if(current.etag!==r.etag||hash(current.data)!==r.beforeHash)fail('Gateway changed. Review again.',409);
    const op={id:randomUUID(),at:new Date(clock()).toISOString(),username:req.dashboard.user.username,version:s.version,status:'running',desiredHash:hash(r.desired),http3Disabled:r.http3Disabled,desiredRoutes:structuredClone(r.routes)};
    s.pending=op;await save(s);
    let message='Gateway configuration applied and read back.',status='succeeded';
    try{await engine('/config/',{method:'POST',headers:{'Content-Type':'application/json','If-Match':r.etag},body:JSON.stringify(r.desired)});if(hash((await engine('/config/')).data)!==op.desiredHash)throw Error('Readback mismatch');}
    catch{try{if(hash((await engine('/config/')).data)!==op.desiredHash){status='needs-attention';message='Apply could not be confirmed. Inspect engine state before retrying.';}}catch{status='needs-attention';message='Apply outcome is uncertain. Work will not be replayed automatically.';}}
    if(status==='succeeded'){s.appliedRoutes=structuredClone(r.routes);s.http3Disabled=r.http3Disabled;}
    s.operations.push({...op,status,message});s.pending=null;await save(s);return {status,message};
  }))));
  return {router,ready,overview,_read:read};
}
