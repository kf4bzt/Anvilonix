import { createReleaseReader } from './lib/releases.js';
import {collectActivity} from './lib/activity.js';
import {createGateway} from './lib/gateway.js';
import {createProtectionRouter} from './lib/protection.js';
import {createRestoreDrills} from './lib/restoreDrills.js';
import {createAssistantRouter} from './lib/assistant.js';
import {createGitopsRouter} from './lib/gitops.js';
import {createHostsRouter,hostUpdatesView} from './lib/hosts.js';
import {createWorkspaceSettings} from './lib/workspaceSettings.js';
import {createDisplayKeys} from './lib/displayKeys.js';
import {historyRequest,historyView} from './lib/history.js';
import {insightsView} from './lib/monitoringInsights.js';
import {secondFactor,qrRows,statusView,codesView} from './lib/twoFactor.js';
import {servicesView,publicStatusView} from './lib/serviceStatus.js';
import {createStatusPage} from './lib/statusPage.js';
import {maintenanceRequest,windowView} from './lib/maintenance.js';
import {createScheduleStore,createUpdateScheduler,scheduleInput} from './lib/updateSchedules.js';
import {createWeeklyReport,reportSettingsInput} from './lib/weeklyReport.js';
import {createRememberedSessions,REMEMBER_MS} from './lib/rememberedSessions.js';
import express from 'express';
import {readFileSync} from 'node:fs';
import { createIdentityRouter } from './lib/identity.js';
import { updatesView } from './lib/updates.js';
import { createGraphicalGateway } from './lib/graphicalGateway.js';
import { createConsoleGateway } from './lib/consoleGateway.js';
import { createLogFollowGateway } from './lib/logFollowGateway.js';
import { createNativeModule } from './lib/native.js';
import cookieSession from 'cookie-session';
import { fileURLToPath } from 'node:url';
const packageVersion=JSON.parse(readFileSync(fileURLToPath(new URL('./package.json',import.meta.url)),'utf8')).version;
import { createClient } from './lib/client.js';
import { collect } from './lib/aggregate.js';
import { createTickets,randomToken,equal } from './lib/sso.js';
export function createApp(config, {clientFactory=createClient,clock=Date.now}={}) {
  if (!config.sessionSecret || config.sessionSecret.length<32) throw new Error('SESSION_SECRET must contain at least 32 characters');
  const native=config.dataDir?createNativeModule({dataDir:config.dataDir,controlUrl:config.controlUrl,clock,loadBalancerPollMs:config.loadBalancerPollMs}):null;
  const app=express(), sessions=new Map(), failures=new Map(),tickets=createTickets({clock});
  if (config.trustProxy) app.set('trust proxy',config.trustProxy);
  app.disable('x-powered-by');
  app.use((req,res,next)=>{
    res.locals.styleNonce=randomToken();
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Content-Security-Policy':`default-src 'self'; script-src 'self'; style-src 'self' 'nonce-${res.locals.styleNonce}'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`});next();
  });
  app.use(cookieSession({name:'anvilonix-dashboard',keys:[config.sessionSecret],maxAge:8*3600000,httpOnly:true,sameSite:'lax',secure:!!config.cookieSecure}));
  // The larger template body is parsed only for a signed-in session, so an anonymous caller gets the 16 KB limit.
  const smallJson=express.json({limit:'16kb'}),templateJson=express.json({limit:'256kb'});
  app.use((req,res,next)=>(((['/api/workspace/templates/preview','/api/workspace/assistant/chat/stream','/api/workspace/assistant/explain'].includes(req.path)||/^\/api\/workspace\/gitops\/servers\/[^/]+\/file$/.test(req.path))&&sessions.has(req.session?.id))?templateJson:smallJson)(req,res,next));
  // Browsers must use the same origin for mutations; machine-only redemption authenticates separately.
  app.use((req,res,next)=>{
    if (['POST','PUT','DELETE','PATCH'].includes(req.method) && req.path!=='/internal/sso/redeem') {
      const origin=req.get('origin');
      if (req.get('sec-fetch-site')==='cross-site' || (origin && origin!==`${req.protocol}://${req.get('host')}`)) return res.status(403).json({error:'Same-origin request required'});
    } next();
  });
  // Remembered sign-ins ("Keep me signed in on this device") come back after a restart.
  const remembered=config.dataDir?createRememberedSessions(config.dataDir,{secret:config.sessionSecret,clock}):null;
  const persistRemembered=()=>remembered?.save([...sessions].filter(([,s])=>s.remember&&!s.revoked).map(([id,s])=>({id,user:s.user,cookies:s.control.cookies?.()||[],expires:s.expires})));
  const rememberedReady=remembered?remembered.load().then(list=>{for(const r of list)if(!sessions.has(r.id))sessions.set(r.id,{user:r.user,control:clientFactory(config.controlUrl,{cookies:r.cookies}),expires:r.expires,cache:null,pending:null,remember:true});}).catch(()=>{}):Promise.resolve();
  const clean=()=>{for(const [id,s]of sessions)if(s.expires<=clock())sessions.delete(id);for(const[k,f]of failures)if(f.until<=clock())failures.delete(k);};
  const READ_ONLY_ROLES=['viewer','operator'];
  // authAny admits every Control role. Everything not explicitly allowed for it uses
  // `auth`, which still requires an administrator, so new routes are admin-only by default.
  // Wall displays (lib/displayKeys.js). A display session holds only a key id in its signed
  // cookie, so it survives restarts; every request rechecks the key. It reads the wall data
  // through one non-administrator Control account and can do nothing else.
  const displayKeys=config.dataDir?createDisplayKeys(config.dataDir,{clock}):null;
  // DISPLAY_TOKEN (a viewer API token) or DISPLAY_USERNAME and DISPLAY_PASSWORD.
  const displayConfigured=!!(displayKeys&&(config.displayToken||(config.displayUsername&&config.displayPassword)));
  const DISPLAY_MAX_AGE=30*86400000;
  // The only routes a wall display session may use mark themselves with this, ahead of authAny.
  const displayAllowed=(req,res,next)=>{req.displayAllowed=true;next();};
  let displaySession=null,displayLogin=null;
  function getDisplaySession(){
    if(displaySession)return Promise.resolve(displaySession);
    displayLogin??=(async()=>{
      if(config.displayToken){
        const control=clientFactory(config.controlUrl,{authorization:`Bearer ${config.displayToken}`});
        const user=await control.request('/api/me').catch(e=>{if(e.status===401)throw Object.assign(new Error('Incus Control rejected the wall display token (DISPLAY_TOKEN): it was revoked or has expired. Create a new viewer token.'),{displayAccount:true});throw e;});
        if(user.role==='admin')throw Object.assign(new Error('The wall display token must not have the administrator role. Use a viewer token.'),{displayAccount:true});
        displaySession={user:{username:user.username,role:'viewer'},control,expires:Infinity,cache:null,pending:null,display:true};
        return displaySession;
      }
      const control=clientFactory(config.controlUrl);
      // A display has no one to type a code, so its account must not use two-factor sign-in.
      const user=await control.login(config.displayUsername,config.displayPassword).catch(e=>{if(/two-factor/.test(e.upstreamMessage||''))throw Object.assign(new Error('The wall display account uses two-factor sign-in, which a screen cannot answer. Use a viewer account without it.'),{displayAccount:true});throw e;});
      if(user.role==='admin')throw Object.assign(new Error('The wall display account must not be an administrator. Use a viewer account.'),{displayAccount:true});
      displaySession={user:{username:user.username,role:'viewer'},control,expires:Infinity,cache:null,pending:null,display:true};
      return displaySession;
    })().finally(()=>{displayLogin=null;});
    return displayLogin;
  }
  async function displayAuth(req,res,next){
    if(!displayConfigured)return res.status(503).json({error:'Wall displays are not set up on this Dashboard.'});
    const record=await displayKeys.get(req.session.display);
    if(!record){req.session=null;return res.status(401).json({error:'This wall display link was revoked. Ask an administrator for a new one.'});}
    if(req.method!=='GET'||!req.displayAllowed)return res.status(403).json({error:'A wall display can only show the wall display.'});
    try{
      let s=await getDisplaySession();
      try{await s.control.request('/api/me');}catch{displaySession=null;s=await getDisplaySession();}
      req.dashboard=s;req.dashboardRole='viewer';req.displayKey=record;
      req.session.seen=Math.floor(clock()/3600000);req.sessionOptions.maxAge=DISPLAY_MAX_AGE;
      displayKeys.touch(record.id).catch(()=>{});next();
    }catch(e){res.status(e.displayAccount?503:502).json({error:e.displayAccount?e.message:'The wall display cannot reach Incus Control right now.'});}
  }
  async function authAny(req,res,next){
    await rememberedReady;clean(); if(req.session?.display)return displayAuth(req,res,next);
    const session=sessions.get(req.session?.id);
    if(!session)return res.status(401).json({error:'Sign in required'});
    try {
      const identity=await session.control.request('/api/me');
      if(identity.username!==session.user.username||(identity.role!=='admin'&&!READ_ONLY_ROLES.includes(identity.role))){sessions.delete(req.session.id);req.session=null;return res.status(403).json({error:'This Incus Control role cannot use Dashboard'});}
      req.dashboard=session;req.dashboardRole=identity.role;next();
    }catch {return res.status(401).json({error:'Incus Control session unavailable. Sign in again.'});}
  }
  const auth=(req,res,next)=>authAny(req,res,err=>err?next(err):req.dashboardRole==='admin'?next():res.status(403).json({error:'Administrator access required'}));
  if(native){const consoles=createConsoleGateway({audit:native.consoleAudit,clock}),graphical=createGraphicalGateway({audit:native.consoleAudit,clock}),logs=createLogFollowGateway({audit:(session,serverId,name)=>native.consoleAudit(session,serverId,name,'log-follow'),clock});app.use('/api/workspace',auth,consoles.router,graphical.router,logs.router,native.router);app.locals.attachConsoles=server=>{consoles.attach(server);graphical.attach(server);logs.attach(server);};}
  const gateway=config.dataDir?createGateway({dataDir:config.dataDir,adminUrl:config.gatewayAdminUrl,httpUrl:config.gatewayHttpUrl,httpsUrl:config.gatewayHttpsUrl,caFile:config.gatewayCAFile,lanAddress:config.gatewayLanAddress,dnsZone:config.gatewayDNSZone,accessProfilesFile:config.gatewayAccessProfilesFile,backendTrustFile:config.gatewayBackendTrustFile,clock}):null;
  if(gateway)app.use('/api/workspace/gateway',auth,gateway.router);
  app.locals.gateway=gateway;
  app.get('/healthz',(req,res)=>res.json({ok:true,app:'anvilonix-dashboard',version:packageVersion}));
  app.post('/api/auth/login',async(req,res,next)=>{
    clean(); const key=req.ip;
    if(failures.get(key)?.count>=8)return res.status(429).json({error:'Too many sign-in attempts. Try again in 15 minutes.'});
    const {username,password}=req.body||{};
    if(typeof username!=='string'||typeof password!=='string'||!username||!password||username.length>128||password.length>1024)return res.status(400).json({error:'Username and password required'});
    let second;try{second=secondFactor(req.body);}catch(e){return res.status(400).json({error:e.message,twoFactorRequired:true});}
    try {
      const control=clientFactory(config.controlUrl),user=await control.login(username,password,second);
      if(user.role!=='admin'&&!READ_ONLY_ROLES.includes(user.role))return res.status(403).json({error:'This Incus Control role cannot use Dashboard'});
      if(sessions.size>=1000)return res.status(503).json({error:'Sign-in capacity reached'});
      let replacedRemembered=false;
      if(req.session?.id){const old=sessions.get(req.session.id);if(old){old.revoked=true;replacedRemembered=!!old.remember;}sessions.delete(req.session.id);}
      const remember=req.body?.remember===true;
      const id=randomToken();sessions.set(id,{user:{username:user.username,role:user.role},control,expires:clock()+(remember?REMEMBER_MS:8*3600000),cache:null,pending:null,remember});req.session={id};failures.delete(key);
      if(remember)req.sessionOptions.maxAge=REMEMBER_MS;
      if(remember||replacedRemembered)await persistRemembered();
      res.json({username:user.username,role:user.role,...(Number.isInteger(user.recoveryCodesLeft)?{recoveryCodesLeft:user.recoveryCodesLeft}:{})});
    }catch(error){
      // The password was right and Control wants the code: not a failed attempt.
      if(error.status===401&&error.upstreamMessage==='two-factor code required')return res.status(401).json({error:'Enter the code from your authenticator app.',twoFactorRequired:true});
      if(error.status===401&&error.upstreamMessage==='invalid two-factor code'){const f=failures.get(key)||{count:0,until:clock()+900000};f.count++;if(failures.size<10000)failures.set(key,f);return res.status(401).json({error:'That code did not work. Use the current code from your app, or a recovery code.',twoFactorRequired:true});}
      if(error.status===401||error.status===429){const f=failures.get(key)||{count:0,until:clock()+900000};f.count++;if(failures.size<10000)failures.set(key,f);return res.status(error.status).json({error:'Sign-in failed. Check your Incus Control credentials.'});}res.status(502).json({error:'Cannot reach Incus Control. Check the Dashboard connection.'});}
  });
  // First-run setup: Control creates the first administrator only while it has no users
  // and only with the one-time token it printed at startup.
  app.get('/api/auth/setup',async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{const status=await clientFactory(config.controlUrl).request('/api/setup/status');res.json({required:status?.required===true});}
    catch(error){if(error.status===404)return res.json({required:false});res.status(502).json({error:'Cannot reach Incus Control. Check the Dashboard connection.'});}
  });
  app.post('/api/auth/setup',async(req,res)=>{
    clean(); const key=req.ip;
    if(failures.get(key)?.count>=8)return res.status(429).json({error:'Too many setup attempts. Try again in 15 minutes.'});
    const {token,username,password}=req.body||{};
    if(typeof token!=='string'||typeof username!=='string'||typeof password!=='string'||!token||!username||token.length>256||username.length>64||password.length>1024)return res.status(400).json({error:'Setup token, username and password required'});
    try{
      const user=await clientFactory(config.controlUrl).request('/api/setup/admin',{method:'POST',body:JSON.stringify({token,username,password})});
      res.status(201).json({username:user.username,role:user.role});
    }catch(error){
      if(error.status===403||error.status===429){const f=failures.get(key)||{count:0,until:clock()+900000};f.count++;if(failures.size<10000)failures.set(key,f);}
      if([400,403,409,429].includes(error.status))return res.status(error.status).json({error:error.upstreamMessage||'Setup failed.'});
      res.status(502).json({error:error.status===404?'Update Incus Control to use first-run setup, or run bin/init.js.':'Cannot reach Incus Control. Check the Dashboard connection.'});
    }
  });
  app.post('/api/display/session',async(req,res,next)=>{
    try{
      clean();const key=req.ip;
      if(failures.get(key)?.count>=8)return res.status(429).json({error:'Too many attempts. Try again in 15 minutes.'});
      if(!displayConfigured)return res.status(503).json({error:'Wall displays are not set up on this Dashboard.'});
      const record=await displayKeys.verify(req.body?.key);
      if(!record){const f=failures.get(key)||{count:0,until:clock()+900000};f.count++;if(failures.size<10000)failures.set(key,f);return res.status(401).json({error:'This wall display link is not valid. It may have been revoked.'});}
      if(req.session?.id){const old=sessions.get(req.session.id);if(old)old.revoked=true;sessions.delete(req.session.id);}
      req.session={display:record.id};req.sessionOptions.maxAge=DISPLAY_MAX_AGE;
      res.json({name:record.name});
    }catch(e){next(e);}
  });
  app.get('/api/workspace/display-keys',auth,async(req,res)=>res.set('Cache-Control','no-store').json({configured:displayConfigured,dataDir:!!displayKeys,keys:displayKeys?await displayKeys.list():[]}));
  app.post('/api/workspace/display-keys',auth,async(req,res,next)=>{try{if(!displayKeys)return res.status(501).json({error:'Display keys need a data directory'});res.status(201).set('Cache-Control','no-store').json(await displayKeys.create(req.body?.name,req.dashboard.user.username));}catch(e){if(e.statusCode===400)return res.status(400).json({error:e.message});next(e);}});
  app.delete('/api/workspace/display-keys/:id',auth,async(req,res,next)=>{try{if(!displayKeys||!(await displayKeys.revoke(req.params.id)))return res.status(404).json({error:'Display not found'});res.json({ok:true});}catch(e){next(e);}});
  app.post('/api/auth/logout',async(req,res)=>{const old=sessions.get(req.session?.id);if(old)old.revoked=true;sessions.delete(req.session?.id);req.session=null;if(old?.remember)await persistRemembered();res.json({ok:true});});
  // Two-factor sign-in for your own account (any signed-in role, like the password).
  const twoFactorCall=async(req,res,path,body)=>{
    try{return await req.dashboard.control.request(path,body===undefined?{}:{method:'POST',body:JSON.stringify(body)});}
    catch(e){
      if(e.status===404)return res.status(409).json({error:'Update Incus Control to 0.2.0-alpha.67 or later for two-factor sign-in.'});
      if(e.status===501)return res.status(501).json({error:'Two-factor sign-in needs BACKUP_SECRET set for Incus Control.'});
      if([400,409,429].includes(e.status)){const m=e.upstreamMessage||'Request refused';return res.status(e.status).json({error:m.charAt(0).toUpperCase()+m.slice(1)+'.'});}
      throw e;
    }
  };
  const credentials=b=>({currentPassword:typeof b?.currentPassword==='string'?b.currentPassword.slice(0,1024):'',...secondFactor(b)});
  app.get('/api/auth/2fa',authAny,async(req,res,next)=>{try{const r=await twoFactorCall(req,res,'/api/me/2fa');if(!res.headersSent)res.set('Cache-Control','no-store').json(statusView(r));}catch(e){next(e);}});
  app.post('/api/auth/2fa/setup',authAny,async(req,res,next)=>{try{const r=await twoFactorCall(req,res,'/api/me/2fa/setup',{currentPassword:credentials(req.body).currentPassword});if(res.headersSent)return;
    if(typeof r?.secret!=='string'||!/^[A-Z2-7]{16,64}$/.test(r.secret))return res.status(502).json({error:'Incus Control returned an invalid setup.'});
    res.set('Cache-Control','no-store').json({secret:r.secret,qr:qrRows(r.uri)});}catch(e){next(e);}});
  app.post('/api/auth/2fa/enable',authAny,async(req,res,next)=>{try{const {code}=secondFactor(req.body);if(!code)return res.status(400).json({error:'Enter the 6-digit code from your authenticator app'});const r=await twoFactorCall(req,res,'/api/me/2fa/enable',{code});if(!res.headersSent)res.set('Cache-Control','no-store').json({recoveryCodes:codesView(r?.recoveryCodes)});}catch(e){next(e);}});
  app.post('/api/auth/2fa/recovery-codes',authAny,async(req,res,next)=>{try{const r=await twoFactorCall(req,res,'/api/me/2fa/recovery-codes',credentials(req.body));if(!res.headersSent)res.set('Cache-Control','no-store').json({recoveryCodes:codesView(r?.recoveryCodes)});}catch(e){next(e);}});
  app.post('/api/auth/2fa/disable',authAny,async(req,res,next)=>{try{await twoFactorCall(req,res,'/api/me/2fa/disable',credentials(req.body));if(!res.headersSent)res.json({ok:true});}catch(e){next(e);}});
  // Any signed-in role may change its own Control password (the only write a read-only role gets).
  app.put('/api/auth/password',authAny,async(req,res,next)=>{
    try{
      const s=req.dashboard,{currentPassword,newPassword}=req.body||{},now=clock();
      s.passwordFailures=(s.passwordFailures||[]).filter(t=>t>now-900000);
      if(s.passwordFailures.length>=5)return res.status(429).json({error:'Too many incorrect current passwords. Try again in 15 minutes.'});
      if(typeof currentPassword!=='string'||!currentPassword||currentPassword.length>1024)return res.status(400).json({error:'Enter your current password'});
      if(typeof newPassword!=='string'||newPassword.length<12||newPassword.length>128||/[\0\r\n]/.test(newPassword))return res.status(400).json({error:'New password must be 12 to 128 characters with no line breaks'});
      if(newPassword===currentPassword)return res.status(400).json({error:'Choose a password different from the current one'});
      try{await s.control.request('/api/me/password',{method:'PUT',body:JSON.stringify({currentPassword,newPassword})});}
      catch(e){if(e.status===400&&/current password/i.test(e.upstreamMessage||'')){s.passwordFailures.push(now);return res.status(400).json({error:'Current password is incorrect'});}throw e;}
      res.json({ok:true});
    }catch(e){next(e);}
  });
  app.get('/api/auth/me',displayAllowed,authAny,(req,res)=>res.json({...req.dashboard.user,role:req.dashboardRole,...(req.displayKey?{display:{name:req.displayKey.name}}:{})}));
  const integrations={};
  if(config.deployUrl&&config.deployUsername&&config.deployPassword){
    const client=clientFactory(config.deployUrl,{loginPath:'/api/auth/login'});let pending;
    integrations.deploy={request:async(path)=>{if(!pending)pending=client.login(config.deployUsername,config.deployPassword).catch(e=>{pending=null;throw e;});await pending;try{return await client.request(path);}catch(e){if(e.status===401){pending=null;}throw e;}}};
  }
  if(config.monitoringUrl&&config.monitorUsername&&config.monitorPassword)integrations.monitoring=clientFactory(config.monitoringUrl,{authorization:`Basic ${Buffer.from(`${config.monitorUsername}:${config.monitorPassword}`).toString('base64')}`});
  if(config.backupsUrl&&config.backupsToken)integrations.backups=clientFactory(config.backupsUrl,{authorization:`Bearer ${config.backupsToken}`});
  // Anvilonix Hosts (optional): SSH-based host scans and updates through fixed playbooks.
  const hostsClient=config.hostsUrl&&config.hostsToken?clientFactory(config.hostsUrl,{authorization:`Bearer ${config.hostsToken}`}):null;
  const releaseClient=origin=>origin?clientFactory(origin):null;
  const releasePeers={backups:releaseClient(config.backupsUrl||config.apps?.backups?.publicUrl),deploy:releaseClient(config.deployUrl||config.apps?.deploy?.publicUrl),monitoring:releaseClient(config.monitoringUrl||config.apps?.monitoring?.publicUrl),site:releaseClient(config.siteUrl)};
  const releases=createReleaseReader({clock,targets:[
    {id:'dashboard',name:'Dashboard',app:'anvilonix-dashboard'},
    {id:'control',name:'Incus Control',app:'incus-control',request:s=>s.control.request},
    ...['backups','deploy','monitoring','site'].map(id=>({id,name:{backups:'Backups',deploy:'Deploy',monitoring:'Monitoring',site:'Project site'}[id],app:'anvilonix-'+id,request:()=>releasePeers[id]?.request})),
  ]});
  app.get('/api/workspace/releases',auth,async(req,res,next)=>{try{res.json(await releases.get(req.dashboard,{force:req.query.refresh==='1'}));}catch(e){next(e);}});
  const appUsers=(session,id)=>{const url={deploy:config.deployUrl,backups:config.backupsUrl}[id];if(!config.apps[id]?.secret||!url)return Promise.resolve(null);const code=tickets.issue(id,{...session.user,scope:'identity-audit'});return clientFactory(url).request('/api/workspace-identity/users',{method:'POST',body:JSON.stringify({code}),timeoutMs:10000});};
  const appAccount=(session,id,action,body)=>{const url={deploy:config.deployUrl,backups:config.backupsUrl}[id];if(!config.apps[id]?.secret||!url)return Promise.resolve(null);const code=tickets.issue(id,{...session.user,scope:'account-management'});return clientFactory(url).request('/api/workspace-accounts/'+action,{method:'POST',body:JSON.stringify({code,...body}),timeoutMs:15000});};
  const appProvision=(session,id,account)=>appAccount(session,id,'provision',account);
  app.use('/api/workspace/identity',auth,createIdentityRouter({appUsers,appProvision,appAccount}));
  const protection=createProtectionRouter({volumeRequest:config.apps.backups?.secret&&config.backupsUrl?async(session,action,body)=>{const scope=['restore-options','restore-preview','restore-apply','inspect','assembly-review','attach-preview','attach-apply'].includes(action)?'recovery-management':'backup-management';const code=tickets.issue('backups',{...session.user,scope});return clientFactory(config.backupsUrl).request('/api/workspace-volumes/'+action,{method:'POST',body:JSON.stringify({...body,code})}).catch(e=>{if([400,404,409].includes(e.status)&&e.upstreamMessage)throw Object.assign(new Error(e.upstreamMessage),{statusCode:e.status,expose:true});throw e;});}:null,getBackups:()=>integrations.backups, backupRequest: config.apps.backups?.secret && config.backupsUrl ? async(session,action,body)=>{const code=tickets.issue('backups',{...session.user,scope:'backup-management'});return clientFactory(config.backupsUrl).request('/api/workspace-backups/'+action,{method:'POST',body:JSON.stringify({...body,code})}).catch(e=>{if([400,409].includes(e.status)&&e.upstreamMessage)throw Object.assign(new Error(e.upstreamMessage),{statusCode:e.status,expose:true});throw e;});}:null, recoveryRequest: config.apps.backups?.secret && config.backupsUrl ? async(session,action,body)=>{const code=tickets.issue('backups',{...session.user,scope:'recovery-management'});return clientFactory(config.backupsUrl).request('/api/workspace-recovery/'+action,{method:'POST',body:JSON.stringify({...body,code})}).catch(e=>{if([400,409].includes(e.status)&&e.upstreamMessage)throw Object.assign(new Error(e.upstreamMessage),{statusCode:e.status,expose:true});throw e;});}:null, scheduleRequest: config.apps.backups?.secret && config.backupsUrl ? async(session,action,body)=>{const code=tickets.issue('backups',{...session.user,scope:'schedule-management'});return clientFactory(config.backupsUrl).request('/api/workspace-schedules/'+action,{method:'POST',body:JSON.stringify({...body,code})});}:null, destinationRequest: config.apps.backups?.secret && config.backupsUrl ? async(session,action,body)=>{const code=tickets.issue('backups',{...session.user,scope:'destination-management'});return clientFactory(config.backupsUrl).request('/api/workspace-targets/'+action,{method:'POST',body:JSON.stringify({...body,code}),timeoutMs:30000}).catch(e=>{if([400,403,404,409,501].includes(e.status)&&e.upstreamMessage)throw Object.assign(new Error(e.upstreamMessage),{statusCode:e.status===403?409:e.status,expose:true});throw e;});}:null, deletionRequest: config.apps.backups?.secret && config.backupsUrl ? async(session,action,body)=>{const code=tickets.issue('backups',{...session.user,scope:'recovery-management'});return clientFactory(config.backupsUrl).request('/api/workspace-backup-deletion/'+action,{method:'POST',body:JSON.stringify({...body,code})}).catch(e=>{if([400,404,409].includes(e.status)&&e.upstreamMessage)throw Object.assign(new Error(e.upstreamMessage),{statusCode:e.status,expose:true});throw e;});}:null, policyRequest: config.apps.backups?.secret && config.backupsUrl ? async(session,action,body)=>{const code=tickets.issue('backups',{...session.user,scope:'schedule-management'});return clientFactory(config.backupsUrl).request('/api/workspace-policies/'+action,{method:'POST',body:JSON.stringify({...body,code})}).catch(e=>{if([400,409].includes(e.status)&&e.upstreamMessage)throw Object.assign(new Error(e.upstreamMessage),{statusCode:e.status,expose:true});throw e;});}:null});
  app.use('/api/workspace/protection',auth,protection);
  // Jarvis: Control keeps the engine, keys and approval tickets; the Dashboard relays.
  app.use('/api/workspace/assistant',auth,createAssistantRouter());
  app.use('/api/workspace/gitops',auth,createGitopsRouter());
  app.use('/api/workspace/hosts',auth,createHostsRouter({getClient:()=>hostsClient,audit:(session,event)=>native?native.auditEvent(session,event):Promise.resolve(),clock}));
  // Restore drills: isolated, throw-away restores that are booted, checked and deleted.
  if(config.dataDir){const drills=createRestoreDrills({dataDir:config.dataDir,getBackups:()=>integrations.backups,recoveryCall:protection.recoveryCall,clock});app.use('/api/workspace/drills',auth,drills.router);app.locals.drills=drills;}
  // Read-only roles get fleet, alerts and audit from their own Control session only: no
  // integration-credential data (Deploy, Monitoring, Backups), operations or app links.
  // Workspace settings (the lab's name): everyone signed in reads them with the overview;
  // administrators change them.
  const settings=config.dataDir?createWorkspaceSettings(config.dataDir):null;
  const workspaceInfo=async()=>settings?await settings.get():{labName:''};
  app.put('/api/workspace/settings',auth,async(req,res,next)=>{try{if(!settings)return res.status(501).json({error:'Workspace settings need a data directory'});res.json(await settings.update({labName:req.body?.labName??''}));}catch(e){if(e.statusCode===400)return res.status(400).json({error:e.message});next(e);}});
  // Service checks from Monitoring: state, uptime and incidents (any signed-in role).
  const serviceStatus=async()=>{
    if(!integrations.monitoring)throw Object.assign(new Error('Add Anvilonix Monitoring for service checks.'),{statusCode:503,expose:true});
    try{return servicesView(await integrations.monitoring.request('/api/services/status'));}
    catch(e){if(e.expose)throw e;if(e.status===404)throw Object.assign(new Error('Update Anvilonix Monitoring to 0.5.0 or later for service uptime.'),{statusCode:409,expose:true});throw Object.assign(new Error('Monitoring service status is unavailable.'),{statusCode:502,expose:true});}
  };
  app.get('/api/monitoring/services',authAny,async(req,res,next)=>{try{res.set('Cache-Control','no-store').json(await serviceStatus());}catch(e){next(e);}});

  // The shared status page (public/status/): one link, created and revoked by an administrator.
  // The key travels in a header, never in a request URL, and wrong keys count toward the sign-in limit.
  const statusPage=config.dataDir?createStatusPage(config.dataDir,{clock}):null;
  let publicCache=null;
  app.get('/api/workspace/status-page',auth,async(req,res,next)=>{try{res.set('Cache-Control','no-store').json({available:!!(statusPage&&integrations.monitoring),...(statusPage?await statusPage.get():{enabled:false})});}catch(e){next(e);}});
  app.post('/api/workspace/status-page',auth,async(req,res,next)=>{try{
    if(!statusPage||!integrations.monitoring)return res.status(503).json({error:'The status page needs Anvilonix Monitoring and a Dashboard data folder.'});
    const key=await statusPage.create(req.dashboard.user.username);publicCache=null;res.status(201).set('Cache-Control','no-store').json({key,...await statusPage.get()});
  }catch(e){next(e);}});
  app.delete('/api/workspace/status-page',auth,async(req,res,next)=>{try{if(statusPage)await statusPage.revoke();publicCache=null;res.json({enabled:false});}catch(e){next(e);}});
  app.get('/api/public/status',async(req,res,next)=>{
    try{
      res.set({'Cache-Control':'no-store','X-Robots-Tag':'noindex'});
      clean();const ip=req.ip;
      if(failures.get(ip)?.count>=8)return res.status(429).json({error:'Too many attempts. Try again in 15 minutes.'});
      if(!statusPage||!(await statusPage.verify(req.get('x-status-key')))){const f=failures.get(ip)||{count:0,until:clock()+900000};f.count++;if(failures.size<10000)failures.set(ip,f);return res.status(401).json({error:'This status page link is not valid. It may have been replaced or turned off.'});}
      if(!publicCache||clock()-publicCache.at>=30000){const title=settings?(await settings.get()).labName:'';publicCache={at:clock(),body:publicStatusView(await serviceStatus(),{title})};}
      res.json(publicCache.body);
    }catch(e){if(e.expose)return res.status(503).json({error:'Status is temporarily unavailable.'});next(e);}
  });

  // Older Control versions do not have these routes.
  const controlFeature=(e,what)=>{if(e.status===404)throw Object.assign(new Error(`Update Incus Control to 0.2.0-alpha.69 or later for ${what}.`),{statusCode:409,expose:true});if(e.status===400&&e.upstreamMessage)throw Object.assign(new Error(e.upstreamMessage.charAt(0).toUpperCase()+e.upstreamMessage.slice(1)+'.'),{statusCode:400,expose:true});throw e;};
  // API tokens (administrators): for services and scripts instead of a person's account.
  const tokenView=t=>({id:String(t.id),name:String(t.name),role:String(t.role),prefix:String(t.prefix),createdAt:t.createdAt||null,createdBy:t.createdBy||'',expiresAt:t.expiresAt||null,lastUsedAt:t.lastUsedAt||null});
  app.get('/api/workspace/api-tokens',auth,async(req,res,next)=>{try{const r=await req.dashboard.control.request('/api/tokens').catch(e=>controlFeature(e,'API tokens'));res.set('Cache-Control','no-store').json((Array.isArray(r)?r:[]).map(tokenView));}catch(e){next(e);}});
  app.post('/api/workspace/api-tokens',auth,async(req,res,next)=>{try{
    const {name,role,expiresInDays}=req.body||{};
    if(!['viewer','operator','admin'].includes(role))return res.status(400).json({error:'Choose a role'});
    if(role==='admin'&&req.body?.confirmAdmin!==true)return res.status(400).json({error:'Confirm that this token may do anything an administrator can, except manage accounts and tokens'});
    const r=await req.dashboard.control.request('/api/tokens',{method:'POST',body:JSON.stringify({name,role,expiresInDays:expiresInDays||null})}).catch(e=>controlFeature(e,'API tokens'));
    if(typeof r?.token!=='string'||!/^anx_[a-f0-9]{12}_[A-Za-z0-9_-]{43}$/.test(r.token))return res.status(502).json({error:'Incus Control returned an invalid token'});
    res.status(201).set('Cache-Control','no-store').json({...tokenView(r),token:r.token});
  }catch(e){next(e);}});
  app.delete('/api/workspace/api-tokens/:id',auth,async(req,res,next)=>{try{if(!/^[a-f0-9]{12}$/.test(req.params.id))return res.status(400).json({error:'Invalid token'});await req.dashboard.control.request(`/api/tokens/${req.params.id}`,{method:'DELETE'}).catch(e=>controlFeature(e,'API tokens'));res.json({ok:true});}catch(e){next(e);}});

  // Maintenance windows: anyone signed in sees them; administrators schedule and end them.
  // Activity: Control's audit trail, alert history and Backups' activity in one timeline
  // (administrators; Control's audit trail is administrator-only).
  app.get('/api/workspace/activity',auth,async(req,res,next)=>{try{res.set('Cache-Control','no-store').json(await collectActivity({control:req.dashboard.control,backups:integrations.backups}));}catch(e){next(e);}});
  // Push notifications on this device (Monitoring page). Control keeps the devices and sends
  // the alerts; it allows operators and admins and lists only the caller's own devices.
  const pushFeature=e=>{if(e.status===404)throw Object.assign(new Error('Update Incus Control to 0.2.0-alpha.72 or later for push notifications.'),{statusCode:409,expose:true});if(e.status===403)throw Object.assign(new Error('Your Incus Control role cannot receive push notifications (operator or admin needed).'),{statusCode:403,expose:true});if(e.status===409&&e.upstreamMessage)throw Object.assign(new Error(e.upstreamMessage),{statusCode:409,expose:true});return controlFeature(e,'push notifications');};
  const person=(req,res,next)=>req.session?.display?res.status(403).json({error:'Wall displays cannot receive push notifications'}):next();
  app.get('/api/workspace/push',authAny,person,async(req,res,next)=>{try{res.set('Cache-Control','no-store').json(await req.dashboard.control.request('/api/push').catch(pushFeature));}catch(e){next(e);}});
  app.post('/api/workspace/push/devices',authAny,person,async(req,res,next)=>{try{
    const b=req.body||{},keys=b.keys||{};
    if(typeof b.endpoint!=='string'||typeof keys.p256dh!=='string'||typeof keys.auth!=='string')return res.status(400).json({error:'The browser did not provide a push subscription'});
    let subject;try{const o=new URL(req.get('origin')||'');if(o.protocol==='https:')subject=o.origin;}catch{}
    res.status(201).json(await req.dashboard.control.request('/api/push/devices',{method:'POST',body:JSON.stringify({endpoint:b.endpoint,keys:{p256dh:keys.p256dh,auth:keys.auth},label:b.label,minSeverity:b.minSeverity,...(subject?{subject}:{})})}).catch(pushFeature));
  }catch(e){next(e);}});
  app.delete('/api/workspace/push/devices/:id',authAny,person,async(req,res,next)=>{try{if(!/^[a-f0-9]{16}$/.test(req.params.id))return res.status(400).json({error:'Invalid device'});res.json(await req.dashboard.control.request(`/api/push/devices/${req.params.id}`,{method:'DELETE'}).catch(pushFeature));}catch(e){next(e);}});
  app.post('/api/workspace/push/devices/:id/test',authAny,person,async(req,res,next)=>{try{if(!/^[a-f0-9]{16}$/.test(req.params.id))return res.status(400).json({error:'Invalid device'});res.json(await req.dashboard.control.request(`/api/push/devices/${req.params.id}/test`,{method:'POST',body:'{}'}).catch(e=>{if(e.status===502)throw Object.assign(new Error(`Test not delivered: ${e.upstreamMessage||'the push service did not accept it'}`),{statusCode:502,expose:true});return pushFeature(e);}));}catch(e){next(e);}});
  app.get('/api/workspace/maintenance',authAny,async(req,res,next)=>{try{const r=await req.dashboard.control.request('/api/maintenance').catch(e=>controlFeature(e,'maintenance windows'));res.set('Cache-Control','no-store').json((Array.isArray(r)?r:[]).slice(0,200).map(windowView));}catch(e){next(e);}});
  app.post('/api/workspace/maintenance',auth,async(req,res,next)=>{try{const body=maintenanceRequest(req.body);const r=await req.dashboard.control.request('/api/maintenance',{method:'POST',body:JSON.stringify(body)}).catch(e=>controlFeature(e,'maintenance windows'));req.dashboard.cache=null;res.status(201).json(windowView({...r,state:Date.parse(r.startsAt)>clock()?'upcoming':'active'}));}catch(e){next(e);}});
  app.post('/api/workspace/maintenance/:id/end',auth,async(req,res,next)=>{try{if(!/^[A-Za-z0-9-]{1,64}$/.test(req.params.id))return res.status(400).json({error:'Invalid window'});const r=await req.dashboard.control.request(`/api/maintenance/${req.params.id}/end`,{method:'POST',body:'{}'}).catch(e=>controlFeature(e,'maintenance windows'));req.dashboard.cache=null;res.json(windowView(r));}catch(e){next(e);}});

  // Monitoring insights: forecasts, right-sizing and active resource alerts (any signed-in role).
  app.get('/api/monitoring/insights',authAny,async(req,res,next)=>{
    try{
      if(!integrations.monitoring)return res.status(503).json({error:'Add Anvilonix Monitoring for insights.'});
      let raw;
      try{raw=await integrations.monitoring.request('/api/insights');}
      catch(e){if(e.status===404)return res.status(409).json({error:'Update Anvilonix Monitoring to 0.4.0 or later for insights.'});return res.status(502).json({error:'Monitoring insights are unavailable.'});}
      res.set('Cache-Control','no-store').json(insightsView(raw));
    }catch(e){next(e);}
  });
  // Monitoring history for one resource (any signed-in role; the Monitoring page is read-only).
  app.get('/api/monitoring/history',authAny,async(req,res,next)=>{
    try{
      if(!integrations.monitoring)return res.status(503).json({error:'Add Anvilonix Monitoring to record history.'});
      const r=historyRequest(req.query);let raw;
      try{raw=await integrations.monitoring.request(r.path);}
      catch(e){if(e.status===404)return res.status(409).json({error:'Update Anvilonix Monitoring to 0.3.0 or later to record history.'});return res.status(502).json({error:'Monitoring history is unavailable.'});}
      res.set('Cache-Control','no-store').json(historyView(raw,r));
    }catch(e){next(e);}
  });
  app.get('/api/dashboard',displayAllowed,authAny,async(req,res,next)=>{
    try{const s=req.dashboard;
      if(req.dashboardRole!=='admin'){
        if(!s.roCache||clock()-s.roCachedAt>=15000){s.roCache=await collect({control:s.control,...(s.display?{backups:integrations.backups,monitoring:integrations.monitoring}:{}),now:clock});s.roCachedAt=clock();}
        return res.json({...s.roCache,readOnly:true,role:req.dashboardRole,capabilities:{native:false},operations:[],apps:[],version:packageVersion,workspace:await workspaceInfo()});
      }
      if(native&&!s.reconciled){s.reconciled=true;native.reconcile(s).catch(()=>{});}
      if(!s.cache||clock()-s.cachedAt>=15000){if(!s.pending)s.pending=collect({control:s.control,...integrations,now:clock}).then(async d=>{const [updates,hostUpdates]=await Promise.all([s.control.request('/api/updates',{timeoutMs:15000}).then(r=>({status:'connected',data:updatesView(r)})).catch(()=>({status:'unavailable',data:null})),hostsClient?hostsClient.request('/api/hosts',{timeoutMs:15000}).then(r=>({status:'connected',data:hostUpdatesView(r)})).catch(()=>({status:'unavailable',data:null})):{status:'unconfigured',data:null}]);d={...d,updates,hostUpdates};s.cache=d;s.cachedAt=clock();return d;}).finally(()=>{s.pending=null;});await s.pending;}
      const local=native?(await native.records(s)).map(d=>{const server=s.cache.fleet.data?.find(v=>v.id===d.serverId),instance=server?.instances?.find(i=>i.name===d.instanceName);if(['created','deployed'].includes(d.status)&&(!server?.reachable||instance?.status!=='Running'))return {...d,instanceStatus:instance?.status||'Not found',serviceStatus:server?.reachable?'not-running':'unavailable',appUrl:null,verification:{...d.verification,message:server?.reachable?'Instance is not running or is no longer listed. Start it and recheck readiness.':'Cluster connection unavailable. Readiness cannot be confirmed.'}};return d;}):[];
      res.json({...s.cache,version:packageVersion,workspace:await workspaceInfo(),capabilities:{native:!!native},operations:native?await native.operations():[],deployments:local.length?{...s.cache.deployments,status:s.cache.deployments.status==='connected'?'connected':'partial',data:[...local,...(s.cache.deployments.data||[])]}:s.cache.deployments,apps:Object.entries(config.apps).map(([id,a])=>({id,name:a.name,url:a.publicUrl,sso:!!a.secret}))});
    }catch(e){next(e);}
  });
  // Only fixed configured callbacks receive codes. No caller-supplied redirect URI.
  app.get('/sso/authorize',(req,res,next)=>{if(!sessions.has(req.session?.id)){const q=new URLSearchParams({app:String(req.query.app||''),state:String(req.query.state||'')});return res.redirect(`/?${q}`);}next();},auth,(req,res)=>{
    const {app:id,state}=req.query,a=config.apps[id];
    if(!a?.secret||typeof state!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(state))return res.status(400).send('Invalid sign-in request');
    const callback=new URL('/sso/callback',a.publicUrl);callback.searchParams.set('state',state);callback.searchParams.set('code',tickets.issue(id,req.dashboard.user));res.redirect(callback.href);
  });
  app.post('/internal/sso/redeem',(req,res)=>{
    const {app:id,code}=req.body||{},a=config.apps[id];
    if(!a?.secret||!equal(req.get('authorization')||'',`Bearer ${a.secret}`))return res.status(401).json({error:'Unauthorized'});
    const identity=tickets.redeem(code,id);if(!identity)return res.status(400).json({error:'Invalid or expired sign-in code'});res.json(identity);
  });
  app.get('/',(req,res)=>res.redirect('/workspace/'+(req.url.includes('?')?req.url.slice(req.url.indexOf('?')):'')));
  // The classic overview is retired; old links land in the workspace.
  app.get(['/classic','/classic/*'],(req,res)=>res.redirect(301,'/workspace/'));
  const workspaceHtml=readFileSync(fileURLToPath(new URL('./public/workspace/index.html',import.meta.url)),'utf8');
  app.get(['/workspace/','/workspace/index.html'],(req,res)=>res.type('html').send(workspaceHtml.replace('CSP_NONCE_PLACEHOLDER',res.locals.styleNonce)));
  app.use(express.static(fileURLToPath(new URL('./public',import.meta.url))));
  const jsonErrors=(err,req,res,next)=>res.status(err.expose?err.statusCode:([400,401,403,404,409].includes(err.status)?err.status:502)).json({error:err.expose?err.message:err.status===409?'The target reported a conflict. Refresh and inspect it.':'Request could not be completed. Check the connection and target state.'});
  app.use(jsonErrors);
  app.locals.native=native;

  // Scheduled OS updates (administrators). The scheduler acts in Control with a saved operator API
  // token; server.js starts its timer.
  const schedules=config.dataDir?createScheduleStore(config.dataDir,{secret:config.sessionSecret,clock}):null;
  const scheduler=schedules?createUpdateScheduler({store:schedules,controlUrl:config.controlUrl,clientFactory,getHostsClient:()=>hostsClient,clock}):null;
  app.locals.updateScheduler=scheduler;
  const scheduleView=s=>({id:s.id,name:s.name,serverId:s.serverId,serverName:s.serverName||s.serverId,days:s.days,time:s.time,timeZone:s.timeZone,enabled:s.enabled,nextRunAt:s.nextRunAt||null,createdBy:s.createdBy,lastRun:s.lastRun||null});
  const needSchedules=res=>{if(!schedules){res.status(503).json({error:'Scheduled updates need a Dashboard data folder.'});return true;}return false;};
  app.get('/api/workspace/update-schedules',auth,async(req,res,next)=>{try{if(needSchedules(res))return;const t=await schedules.token();
    res.set('Cache-Control','no-store').json({hostsConfigured:!!hostsClient,token:t?{set:true,name:t.name,role:t.role,savedAt:t.savedAt,savedBy:t.savedBy}:{set:false},running:scheduler.running(),schedules:(await schedules.list()).map(scheduleView)});}catch(e){next(e);}});
  app.put('/api/workspace/update-schedules/token',auth,async(req,res,next)=>{try{if(needSchedules(res))return;
    const token=typeof req.body?.token==='string'?req.body.token.trim():'';
    if(!/^anx_[a-f0-9]{12}_[A-Za-z0-9_-]{43}$/.test(token))return res.status(400).json({error:'Paste an Incus Control API token (anx_…) with the operator role'});
    let me;try{me=await clientFactory(config.controlUrl,{authorization:`Bearer ${token}`}).request('/api/me');}catch(e){return res.status(400).json({error:e.status===401?'Incus Control rejected that token (revoked, expired or mistyped).':'Incus Control could not be reached to check the token.'});}
    if(!['operator','admin'].includes(me?.role))return res.status(400).json({error:'That token has the viewer role. Scheduled updates need an operator token.'});
    await schedules.setToken({token,name:String(me.username||''),role:me.role,savedAt:new Date(clock()).toISOString(),savedBy:req.dashboard.user.username});
    res.json({set:true,name:me.username,role:me.role});
  }catch(e){next(e);}});
  app.delete('/api/workspace/update-schedules/token',auth,async(req,res,next)=>{try{if(needSchedules(res))return;await schedules.setToken(null);res.json({set:false});}catch(e){next(e);}});
  app.post('/api/workspace/update-schedules',auth,async(req,res,next)=>{try{if(needSchedules(res))return;
    const input=scheduleInput(req.body);
    const server=((await req.dashboard.control.request('/api/servers'))||[]).find(s=>s?.id===input.serverId);
    if(!server)return res.status(400).json({error:'That connection is not registered in Incus Control'});
    res.status(201).json(scheduleView(await schedules.create({...input,serverName:String(server.name||server.id).slice(0,128)},req.dashboard.user.username)));
  }catch(e){next(e);}});
  app.put('/api/workspace/update-schedules/:id',auth,async(req,res,next)=>{try{if(needSchedules(res))return;
    const current=await schedules.get(req.params.id);if(!current)return res.status(404).json({error:'Schedule not found'});
    const {name,days,time,timeZone,enabled}=scheduleInput({...req.body,serverId:current.serverId},current);
    res.json(scheduleView(await schedules.update(current.id,{name,days,time,timeZone,enabled})));
  }catch(e){next(e);}});
  app.delete('/api/workspace/update-schedules/:id',auth,async(req,res,next)=>{try{if(needSchedules(res))return;res.status((await schedules.remove(req.params.id))?200:404).json({ok:true});}catch(e){next(e);}});
  app.post('/api/workspace/update-schedules/:id/run',auth,async(req,res,next)=>{try{if(needSchedules(res))return;
    const s=await schedules.get(req.params.id);if(!s)return res.status(404).json({error:'Schedule not found'});
    if(!(await schedules.token()))return res.status(409).json({error:'Save an operator API token for scheduled updates first.'});
    scheduler.runNow(s).catch(()=>{});res.status(202).json({started:true});
  }catch(e){next(e);}});
  // The weekly lab report (administrators): gathered from Control (through the scheduled-updates
  // token), Monitoring, Backups and the update schedules; sent through Control's notifications.
  const reportControl=async()=>{const t=schedules&&await schedules.token();if(!t)throw Object.assign(new Error('Needs an operator API token: create one under Administration → API tokens, then save it under Host access → Scheduled updates.'),{statusCode:409,expose:true});return clientFactory(config.controlUrl,{authorization:`Bearer ${t.token}`});};
  const weeklyReport=config.dataDir?createWeeklyReport({dataDir:config.dataDir,clock,
    gather:async()=>{
      const control=await reportControl();
      const [alerts,services,insights,snap]=await Promise.all([
        control.request('/api/alerts').catch(()=>null),
        integrations.monitoring?integrations.monitoring.request('/api/services/status').then(servicesView).catch(()=>null):Promise.resolve(undefined),
        integrations.monitoring?integrations.monitoring.request('/api/insights').then(insightsView).catch(()=>null):Promise.resolve(undefined),
        integrations.backups?collect({control,backups:integrations.backups,now:clock}).catch(()=>null):Promise.resolve(null),
      ]);
      return {labName:settings?(await settings.get()).labName:'',alerts,services:services===undefined?{services:[],incidents:[]}:services,insights:insights===undefined?null:insights,backups:snap?.backups?.data||null,schedules:schedules?await schedules.list():[]};
    },
    send:async report=>(await reportControl()).request('/api/notifications',{method:'POST',body:JSON.stringify(report)}),
  }):null;
  app.locals.weeklyReport=weeklyReport;
  const needReport=res=>{if(!weeklyReport){res.status(503).json({error:'The weekly report needs a Dashboard data folder.'});return true;}return false;};
  const reportView=async()=>{const s=await weeklyReport.load();return {enabled:!!s.enabled,day:s.day,time:s.time,timeZone:s.timeZone,nextRunAt:s.nextRunAt||null,lastSent:s.lastSent||null,tokenSet:!!(schedules&&await schedules.token())};};
  app.get('/api/workspace/weekly-report',auth,async(req,res,next)=>{try{if(needReport(res))return;res.set('Cache-Control','no-store').json(await reportView());}catch(e){next(e);}});
  app.put('/api/workspace/weekly-report',auth,async(req,res,next)=>{try{if(needReport(res))return;await weeklyReport.update(reportSettingsInput(req.body));res.json(await reportView());}catch(e){next(e);}});
  app.post('/api/workspace/weekly-report/preview',auth,async(req,res,next)=>{try{if(needReport(res))return;res.set('Cache-Control','no-store').json(await weeklyReport.preview());}catch(e){next(e);}});
  app.post('/api/workspace/weekly-report/send',auth,async(req,res,next)=>{try{if(needReport(res))return;
    res.json(await weeklyReport.sendNow());
  }catch(e){next(e);}});
  // The routes above are registered after the first error handler, so they need their own.
  app.use(jsonErrors);
  return app;
}
