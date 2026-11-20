import {runId,runView,baselineRequest,notesRequest} from './maintenanceRuns.js';
import {serviceChoices,serviceChange,declarationView} from './topologyServices.js';
import {maintenanceOptions,readMaintenancePreview} from './maintenancePreview.js';
import {failureOptions,readFailureSimulation,readFailureReadiness} from './failureSimulation.js';
import {ruleFromInput,forwardsView,forwardPreview} from './networkForwards.js';
import {lbName,lbListView,lbDetailView,lbStatusView,lbSpecInput} from './loadBalancers.js';
import {readTopology} from './topology.js';
import {operationFailure,operationHistory,operationDetail,observeSnapshot} from './operationDiagnostics.js';
import { createInsightsReader } from './insights.js';
import { infrastructureInventory, resourceDetail } from './infrastructure.js';
import { Router } from 'express';
import { instanceChoices, validateInstanceCreate } from './instanceCreate.js';
import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { reconcileJobs } from './reconcile.js';
import { createStores } from './modules/deploy/deploymentStore.js';
import { builtinTemplates } from './modules/deploy/templates.js';
import { buildDeploySpec, validateTemplate } from './modules/deploy/templateSchema.js';
import { readinessCheck, classifyReadiness } from './modules/deploy/readiness.js';
import { guestEntry, updatesView } from './updates.js';
import { newUser, userChange, userView, validUserId } from './users.js';
import { alertView, alertPatch, webhookChange, webhookHost } from './alertConfig.js';
import { profileChange, editableView, snapshot, controlBody } from './profileSettings.js';
import { changeSpec, networkState } from './networkChanges.js';
import { createSpec, growSpec, deleteSpec, deleteState, POOL_DRIVERS } from './storagePools.js';
import { resolveAppAccess, appUrl } from './appAccess.js';
const segment = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value) && !value.includes('..');
const enc = encodeURIComponent;
const wrap = fn => (req,res,next) => Promise.resolve(fn(req,res)).catch(e=>{if(e.statusCode===400)e.expose=true;next(e);});
const fail = (message,status=400) => { throw Object.assign(new Error(message),{statusCode:status,expose:true}); };
// What a failed job tells the operator. A service that answered with an error gets
// its own words; no answer at all (timeout, connection lost) really is unknown.
const jobFailure = error => error.expose?error.message:typeof error.upstreamMessage==='string'&&error.upstreamMessage?`The operation failed: ${error.upstreamMessage.replace(/\.$/,'')}. Inspect the target before retrying.`:'Completion could not be confirmed. Inspect the target before retrying.';
const viewTemplate = (t,origin='built-in') => ({origin,id:t.id,name:t.name,description:t.description,category:t.category,icon:t.icon,cpu:t.spec.cpu??1,memory:t.spec.memory??'1GiB',disk:t.spec.disk??'10GiB',image:t.spec.image,imageSource:t.spec.imageSource||'remote',sourceServerId:t.origin?.serverId||null,sourceInstance:t.origin?.instance||null,type:t.spec.type,hasWeb:!!t.access,ports:t.ports||[],inputs:t.inputs||[],notes:t.notes||''});
const publicRecord = r => ({id:r.id,origin:'native',instanceName:r.instanceName,templateName:r.templateName,serverId:r.serverId,status:r.status,serviceStatus:r.serviceStatus,verification:r.verification,deployedAt:r.deployedAt,username:r.username,appUrl:r.appUrl||null,instanceStatus:r.instanceStatus});

// One process owns these atomic file stores. Credentials and rendered cloud-init never enter them.
// Unfinished work is marked uncertain on restart and is NEVER replayed automatically.
export function createNativeModule({dataDir,controlUrl,clock=Date.now,loadBalancerPollMs=10000}) {
  const {jobs,deployments,customTemplates}=createStores(dataDir), templateReviews=new Map();
  const findTemplate=async id=>builtinTemplates.find(t=>t.id===id)||await customTemplates.get(id);
  const active=new Set(), sessions=new Map(), checking=new Set(), profileReviews=new Map(), bridgeReviews=new Map(), poolReviews=new Map(), networkReviews=new Map(), settingsReviews=new Map(), checkpointReviews=new Map(), nicReviews=new Map(), resourceReviews=new Map(), diskReviews=new Map(), startupReviews=new Map(), snapshotPolicyReviews=new Map(), snapshotExpiryReviews=new Map(), imageCleanupReviews=new Map(), publishReviews=new Map();
  let count=0, gate=Promise.resolve();
  const initialized=(async()=>{for(const j of await jobs.list())if(['queued','running'].includes(j.status))await jobs.update(j.id,{status:'needs-attention',finishedAt:new Date(clock()).toISOString(),message:'Application restarted. Check the target before retrying; work was not replayed.'});for(const d of await deployments.list())if(['submitting','deleting'].includes(d.status))await deployments.update(d.id,{status:d.status==='deleting'?'delete-uncertain':'needs-attention'});})();
  const path=(s,n='')=>`/api/servers/${enc(s)}${n?`/instances/${enc(n)}`:''}`;
  async function identity(session) { if(session.revoked||session.expires<=clock())fail('Sign in again before starting this operation',401);const me=await session.control.request('/api/me');if(me.role!=='admin'||me.username!==session.user.username)fail('Administrator access is no longer available',403); }
  function jobView(j){const {requestId,digest,...v}=j;return v;}
  async function enqueue(req,{kind,serverId,instanceName,resourceKey,body,intent},run) {
    const session=req.dashboard,requestId=req.body?.requestId;
    if(typeof requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(requestId))fail('A valid operation request ID is required');
    const digest=createHash('sha256').update(JSON.stringify({kind,serverId,instanceName,body})).digest('hex');
    const submit=gate.then(async()=>{
      await initialized;
      const rows=await jobs.list(),previous=rows.find(j=>j.requestId===requestId&&j.username===session.user.username);
      if(previous){if(previous.digest!==digest)fail('Request ID was already used for different work',409);return jobView(previous);}
      if(count>=2)fail('Two operations are already running. Wait for one to finish.',409);
      if(rows.length>=5000)fail('Operation history capacity reached; contact the administrator',503);
      const resource=`${serverId}/${resourceKey||instanceName||'connection'}`;
      const cleanupLock=`${serverId}/image-cleanup`;
      if(active.has(resource)||active.has(cleanupLock)||(resource===cleanupLock&&[...active].some(key=>key.startsWith(serverId+'/'))))fail('Another operation is running for this resource or image cleanup connection',409);
      const job={id:randomUUID(),requestId,digest,kind,serverId,instanceName,...(intent?{intent}:{}),username:session.user.username,status:'queued',deployedAt:new Date(clock()).toISOString(),message:'Waiting to start'};
      const registry=await session.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Server is no longer registered',409);
      const bound={apiUrl:target.apiUrl,fingerprint:target.fingerprint};
      job.connection=bound;await jobs.add(job);active.add(resource);count++;
      // The response is durable before work starts. Do not retry upstream mutations.
      Promise.resolve().then(async()=>{
        try {await identity(session);const servers=await session.control.request('/api/servers'),current=servers.find(s=>s.id===serverId);if(!current||current.apiUrl!==bound.apiUrl||current.fingerprint!==bound.fingerprint)fail('Connection changed before execution',409);await jobs.update(job.id,{status:'running',message:'Working',startedAt:new Date(clock()).toISOString()});const result=await run(session,job);await jobs.update(job.id,{status:'succeeded',message:result?.message||'Operation completed',finishedAt:new Date(clock()).toISOString()});}
        catch (error) {await jobs.update(job.id,{status:'needs-attention',message:jobFailure(error),failure:operationFailure(error),finishedAt:new Date(clock()).toISOString()});}
        finally {active.delete(resource);count--;session.cache=null;}
      }).catch(()=>{});
      return jobView(job);
    });gate=submit.catch(()=>{});return submit;
  }
  async function verify(record,session) {
    if(checking.has(record.id)||!['created','deployed'].includes(record.status))return;
    checking.add(record.id);
    try {
      await identity(session);
      const registry=await session.control.request('/api/servers'),target=registry.find(s=>s.id===record.serverId);if(record.connection&&(!target||target.apiUrl!==record.connection.apiUrl||target.fingerprint!==record.connection.fingerprint))fail('Deployment connection changed',409);
      const list=await session.control.request(`${path(record.serverId)}/instances`);
      const instance=list.find(i=>i.name===record.instanceName);
      const access=record.appAccess?.target==='instance'&&!record.appAccess?.hostname?{...record.appAccess,hostname:instance?.ipv4}:record.appAccess;
      const result=instance?.status==='Running'?await session.control.request(`${path(record.serverId,record.instanceName)}/readiness`,{method:'POST',body:JSON.stringify({check:record.readinessCheck}),timeoutMs:45000}):null;
      const verification=result?classifyReadiness(result,clock()-Date.parse(record.deployedAt)>1800000):{status:'not-running',message:'The instance is not running or is no longer listed. Check its state before rechecking.'};
      verification.checkedAt=new Date(clock()).toISOString();
      const servers=await session.control.request('/api/servers');
      await deployments.update(record.id,{verification,serviceStatus:verification.status,instanceStatus:instance?.status||'Not found',appAccess:access,appUrl:appUrl({...record,instanceStatus:instance?.status||'Not found',appAccess:access},servers.find(s=>s.id===record.serverId))});
    }catch {await deployments.update(record.id,{serviceStatus:'unavailable',verification:{status:'unavailable',message:'Readiness unavailable. Check your session, connection and guest agent, then recheck.',checkedAt:new Date(clock()).toISOString()}});}
    finally{checking.delete(record.id);}
  }
  let ticking=false;
  async function tick(){if(ticking)return;ticking=true;try{await initialized;const records=(await deployments.list()).filter(r=>r.status==='created'&&!['ready','manual-check','setup-failed','timed-out'].includes(r.serviceStatus));for(const r of records.sort((a,b)=>(a.verification?.checkedAt||'').localeCompare(b.verification?.checkedAt||'')).slice(0,2)){const session=sessions.get(r.username);if(!session||session.revoked||session.expires<=clock())continue;if(clock()-Date.parse(r.deployedAt)>1800000){await deployments.update(r.id,{serviceStatus:'timed-out',verification:{status:'timed-out',message:'Automatic checks ended after 30 minutes. Recheck manually.',checkedAt:new Date(clock()).toISOString()}});continue;}await verify(r,session);}}finally{ticking=false;}}
  const router=Router();
  router.use((req,res,next)=>{sessions.set(req.dashboard.user.username,req.dashboard);for(const[k,s]of sessions)if(s.expires<=clock())sessions.delete(k);next();});
  router.get('/templates',wrap(async(req,res)=>res.json([...builtinTemplates.map(t=>viewTemplate(t)),...(await customTemplates.list()).map(t=>viewTemplate(t,'custom'))])));
  const validTemplateId=id=>/^[a-z][a-z0-9-]{0,63}$/.test(id);
  async function checkTemplateId(id){if(builtinTemplates.some(t=>t.id===id)||await customTemplates.get(id))fail('A template with that id already exists; change the id to import a variant',409);if((await customTemplates.list()).length>=100)fail('Custom template limit reached; remove one first',409);}
  router.post('/templates/preview',wrap(async(req,res)=>{
    for(const[id,r]of templateReviews)if(r.expires<=clock())templateReviews.delete(id);
    if(templateReviews.size>=50||[...templateReviews.values()].filter(r=>r.session===req.dashboard).length>=5)fail('Too many pending template reviews; wait for an earlier review to expire',429);
    const template=validateTemplate(req.body);await checkTemplateId(template.id);
    buildDeploySpec(template,'review-check',{},Object.fromEntries((template.inputs||[]).map(f=>[f.name,f.type==='email'?'admin@lab.test':'app.lab.test'])));
    const reviewId=randomUUID(),expires=clock()+300000;templateReviews.set(reviewId,{session:req.dashboard,template,expires});
    res.json({template,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/templates',wrap(async(req,res)=>{
    const ticket=templateReviews.get(req.body?.reviewId);
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard)fail('Template review expired or does not match this session; review again',409);
    if(req.body.confirmName!==ticket.template.id)fail('Confirm the exact template id');
    await checkTemplateId(ticket.template.id);await customTemplates.add(ticket.template);templateReviews.delete(req.body.reviewId);
    res.status(201).json(viewTemplate(ticket.template,'custom'));
  }));
  router.get('/templates/:id/export',wrap(async(req,res)=>{if(!validTemplateId(req.params.id))fail('Invalid template id');const t=await findTemplate(req.params.id);if(!t)fail('Template not found',404);res.attachment(`${t.id}.json`).json(validateTemplate(t));}));
  router.delete('/templates/:id',wrap(async(req,res)=>{
    if(!validTemplateId(req.params.id))fail('Invalid template id');
    if(builtinTemplates.some(t=>t.id===req.params.id))fail('Built-in templates cannot be removed',409);
    if(!await customTemplates.get(req.params.id))fail('Template not found',404);
    if(req.body?.confirmName!==req.params.id)fail('Confirm the exact template id');
    await customTemplates.remove(req.params.id);res.json({ok:true});
  }));
  router.get('/operations',wrap(async(req,res)=>{await initialized;res.json((await jobs.list()).slice(0,100).map(jobView));}));
  router.get('/operations/history',wrap(async(req,res)=>{await initialized;res.set('Cache-Control','no-store').json(operationHistory(await jobs.list(),{status:req.query.status??'all',query:req.query.query??'',page:req.query.page??'0'}));}));
  async function recordedOperation(id){await initialized;if(!segment(id))fail('Invalid operation ID');const job=(await jobs.list()).find(j=>j.id===id);if(!job)fail('Operation not found',404);return job;}
  async function operationRegistry(session){try{const rows=await session.control.request('/api/servers');return Array.isArray(rows)?rows:[];}catch{return [];}}
  router.get('/operations/:id',wrap(async(req,res)=>{const job=await recordedOperation(req.params.id);res.set('Cache-Control','no-store').json(operationDetail(job,await operationRegistry(req.dashboard)));}));
  router.get('/operations/:id/snapshot-observation',wrap(async(req,res)=>{const job=await recordedOperation(req.params.id);res.set('Cache-Control','no-store').json(await observeSnapshot(job,{registry:await operationRegistry(req.dashboard),request:(p,o)=>req.dashboard.control.request(p,o),now:clock()}));}));
  router.get('/connections',wrap(async(req,res)=>{const rows=await req.dashboard.control.request('/api/servers');res.json(rows.map(s=>({id:s.id,name:s.name,apiUrl:s.apiUrl,fingerprint:s.fingerprint})));}));
  function connection(body) {
    if(typeof body.name!=='string'||!body.name.trim()||body.name.length>100)fail('Enter a connection name');
    let u;try{u=new URL(body.apiUrl);}catch{fail('Enter an HTTPS Incus address with its port');}
    if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)fail('Use an HTTPS origin without a path or embedded credentials');
    if(typeof body.fingerprint!=='string'||! /^(?:[a-fA-F0-9]{64}|(?:[a-fA-F0-9]{2}:){31}[a-fA-F0-9]{2})$/.test(body.fingerprint))fail('Enter the independently verified SHA-256 certificate fingerprint');
    return {name:body.name.trim(),apiUrl:u.origin,fingerprint:body.fingerprint};
  }
  // Control's Incus client certificate, for the first-run trust step. Public material only.
  router.get('/client-certificate',wrap(async(req,res)=>{const c=await req.dashboard.control.request('/api/client-certificate'),t=(v,n)=>typeof v==='string'?v.slice(0,n):'';
    if(!/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(c?.pem||'')||!/^[0-9a-f]{64}$/.test(c?.fingerprint||''))fail('Control returned an unreadable client certificate',502);
    res.set('Cache-Control','no-store').json({pem:c.pem.slice(0,8000),fingerprint:c.fingerprint,subject:t(c.subject,200),validTo:t(c.validTo,40)});}));
  router.post('/connections',wrap(async(req,res)=>{const payload=connection(req.body);const result=await req.dashboard.control.request('/api/servers',{method:'POST',body:JSON.stringify(payload)});req.dashboard.cache=null;res.status(201).json({id:result.id,name:result.name,apiUrl:result.apiUrl,fingerprint:result.fingerprint});}));
  router.put('/connections/:serverId',wrap(async(req,res)=>{if(!segment(req.params.serverId))fail('Invalid server');const payload=connection(req.body);const result=await req.dashboard.control.request(path(req.params.serverId),{method:'PUT',body:JSON.stringify(payload)});req.dashboard.cache=null;res.json({id:result.id,name:result.name,apiUrl:result.apiUrl,fingerprint:result.fingerprint});}));
  router.delete('/connections/:serverId',wrap(async(req,res)=>{if(!segment(req.params.serverId))fail('Invalid server');const rows=await req.dashboard.control.request('/api/servers'),s=rows.find(s=>s.id===req.params.serverId);if(!s)fail('Connection not found',404);if(req.body?.confirmName!==s.name)fail('Type the connection name to unregister it');await req.dashboard.control.request(path(s.id),{method:'DELETE'});req.dashboard.cache=null;res.json({ok:true});}));
  router.param('serverId',(req,res,next,id)=>segment(id)?next():res.status(400).json({error:'Invalid server ID'}));
  router.param('name',(req,res,next,name)=>segment(name)?next():res.status(400).json({error:'Invalid instance name'}));
  async function reviewedRequest(session,url,options){
    try{return await session.control.request(url,options);}
    catch(error){if([400,409].includes(error.status)&&typeof error.upstreamMessage==='string'&&error.upstreamMessage.length<=512)fail(error.upstreamMessage,error.status);throw error;}
  }
  for(const instance of [false,true]){
    const route=instance?'/servers/:serverId/instances/:name/resource-profiles':'/servers/:serverId/resource-profiles';
    const controlPath=(server,name)=>`${path(server,instance?name:'')}/resource-profiles`;
    router.get(route+'/options',wrap(async(req,res)=>res.json(await reviewedRequest(req.dashboard,controlPath(req.params.serverId,req.params.name)+'/options',{timeoutMs:30000}))));
    router.post(route+'/preview',wrap(async(req,res)=>{
      for(const[id,r]of resourceReviews)if(r.expires<=clock())resourceReviews.delete(id);
      if(resourceReviews.size>=100||[...resourceReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending resource profile reviews',429);
      const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
      const intent=Object.fromEntries((instance?['action','profileName']:['name','description','cpu','memory']).map(k=>[k,req.body?.[k]]));
      const review=await reviewedRequest(req.dashboard,controlPath(serverId,name)+'/preview',{method:'POST',body:JSON.stringify(intent),timeoutMs:30000});
      if(typeof review.revision!=='string'||(instance?review.instance?.name!==name||!review.instance.uuid||review.profileName!==intent.profileName||review.action!==intent.action:review.profile?.name!==intent.name))fail('Resource profile review unavailable',503);
      const reviewId=randomUUID(),expires=clock()+300000;resourceReviews.set(reviewId,{session:req.dashboard,serverId,name,instance,intent,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});const {revision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
    }));
    router.post(route,wrap(async(req,res)=>{
      const {serverId,name}=req.params,ticket=resourceReviews.get(req.body?.reviewId);if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.instance!==instance||ticket.expires<=clock())fail('Resource profile review expired or does not match; review again',409);
      const r=ticket.review;if(req.body.confirmName!==(instance?name:r.profile.name)||instance&&req.body.confirmProfile!==r.profileName)fail('Confirm the selected instance/profile');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
      const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
      const body={...ticket.intent,revision:r.revision,confirmName:instance?name:r.profile.name,...(instance?{expectedUuid:r.instance.uuid,confirmProfile:r.profileName}:{})};ticket.requestId=req.body.requestId;
      res.status(202).json(await enqueue(req,{kind:instance?r.action+'-resource-profile':'create-resource-profile',serverId,instanceName:instance?name:'profile:'+r.profile.name,body},async s=>{
        if(ticket.expires<=clock())fail('Profile review expired before execution',409);await reviewedRequest(s,controlPath(serverId,name),{method:'POST',body:JSON.stringify(body),timeoutMs:90000});return {message:instance?'Resource profile assignment confirmed. Instance remains stopped; review effective CPU/memory limits.':'Unused CPU/memory resource profile created. No instances were changed.'};
      }));
    }));
  }
  const diskPath=(server,name)=>`${path(server,name)}/root-disk`;
  router.get('/servers/:serverId/instances/:name/root-disk/options',wrap(async(req,res)=>res.json(await reviewedRequest(req.dashboard,diskPath(req.params.serverId,req.params.name)+'/options',{timeoutMs:30000}))));
  router.post('/servers/:serverId/instances/:name/root-disk/preview',wrap(async(req,res)=>{
    for(const[id,r]of diskReviews)if(r.expires<=clock())diskReviews.delete(id);
    if(diskReviews.size>=100||[...diskReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending disk reviews',429);
    const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const intent={size:req.body?.size},review=await reviewedRequest(req.dashboard,diskPath(serverId,name)+'/preview',{method:'POST',body:JSON.stringify(intent),timeoutMs:30000});
    if(typeof review.revision!=='string'||review.instance?.name!==name||!review.instance.uuid||review.size!==intent.size)fail('Disk review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;diskReviews.set(reviewId,{session:req.dashboard,serverId,name,intent,review,expires,quota:false,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});const {revision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/instances/:name/root-disk',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=diskReviews.get(req.body?.reviewId);if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.quota!==false||ticket.expires<=clock())fail('Disk review expired or does not match; review again',409);
    const r=ticket.review;if(req.body.confirmName!==name||req.body.confirmSize!==r.size)fail('Confirm the instance name and new disk size');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const body={...ticket.intent,revision:r.revision,expectedUuid:r.instance.uuid,confirmName:name,confirmSize:r.size};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'expand-root-disk',serverId,instanceName:name,body},async s=>{
      if(ticket.expires<=clock())fail('Disk review expired before execution',409);await reviewedRequest(s,diskPath(serverId,name),{method:'POST',body:JSON.stringify(body),timeoutMs:90000});return {message:r.vm?'VM root disk configuration confirmed. Instance remains stopped. Start it when ready, then inspect guest disk, partitions and filesystem capacity; no guest resize commands were run.':'Root disk configuration confirmed. Instance remains stopped; guest capacity and application health are unverified.'};
    }));
  }));
  router.post('/servers/:serverId/instances/:name/root-disk/state-quota/preview',wrap(async(req,res)=>{
    for(const[id,r]of diskReviews)if(r.expires<=clock())diskReviews.delete(id);
    if(diskReviews.size>=100||[...diskReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending disk reviews',429);
    const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const intent={size:req.body?.size},review=await reviewedRequest(req.dashboard,diskPath(serverId,name)+'/state-quota/preview',{method:'POST',body:JSON.stringify(intent),timeoutMs:30000});
    if(typeof review.revision!=='string'||review.instance?.name!==name||!review.instance.uuid||review.size!==intent.size)fail('Disk review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;diskReviews.set(reviewId,{session:req.dashboard,serverId,name,intent,review,expires,quota:true,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});const {revision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/instances/:name/root-disk/state-quota',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=diskReviews.get(req.body?.reviewId);if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.quota!==true||ticket.expires<=clock())fail('Disk review expired or does not match; review again',409);
    const r=ticket.review;if(req.body.confirmName!==name||req.body.confirmSize!==r.size)fail('Confirm the instance name and new disk size');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const body={...ticket.intent,revision:r.revision,expectedUuid:r.instance.uuid,confirmName:name,confirmSize:r.size};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'set-state-quota',serverId,instanceName:name,body},async s=>{
      if(ticket.expires<=clock())fail('Disk review expired before execution',409);await reviewedRequest(s,diskPath(serverId,name)+'/state-quota',{method:'POST',body:JSON.stringify(body),timeoutMs:90000});return {message:'Btrfs state quota confirmed. Root disk size is unchanged and the VM remains stopped. Reopen Expand root disk to review the separate expansion.'};
    }));
  }));
  const startupPath=(server,name)=>`${path(server,name)}/startup-settings`;
  router.get('/servers/:serverId/instances/:name/startup-settings/options',wrap(async(req,res)=>{res.set('Cache-Control','no-store');res.json(await reviewedRequest(req.dashboard,startupPath(req.params.serverId,req.params.name)+'/options'));}));
  router.post('/servers/:serverId/instances/:name/startup-settings/preview',wrap(async(req,res)=>{
    for(const[id,r]of startupReviews)if(r.expires<=clock())startupReviews.delete(id);
    if(startupReviews.size>=100||[...startupReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending startup reviews',429);
    const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const intent=Object.fromEntries(['autostart','priority','delay'].map(k=>[k,req.body?.[k]])),review=await reviewedRequest(req.dashboard,startupPath(serverId,name)+'/preview',{method:'POST',body:JSON.stringify(intent)});
    if(review.instance?.name!==name||!review.instance.uuid||typeof review.revision!=='string'||!review.after||!Array.isArray(review.changes))fail('Startup review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;startupReviews.set(reviewId,{session:req.dashboard,serverId,name,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {revision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/instances/:name/startup-settings',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=startupReviews.get(req.body?.reviewId);
    if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.expires<=clock())fail('Startup review expired or does not match; review again',409);
    if(req.body.confirmName!==name)fail('Confirm the exact instance name');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const r=ticket.review,body={...Object.fromEntries(['autostart','priority','delay'].map(k=>[k,r.after[k]])),expectedUuid:r.instance.uuid,revision:r.revision,confirmName:name};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'startup-settings',serverId,instanceName:name,body},async s=>{if(ticket.expires<=clock())fail('Startup review expired before execution',409);await reviewedRequest(s,startupPath(serverId,name),{method:'POST',body:JSON.stringify(body),timeoutMs:90000});return {message:'Startup settings confirmed. No power action was requested; policy applies at future Incus daemon/host startup.'};}));
  }));
  const snapshotPolicyPath=(server,name)=>`${path(server,name)}/snapshot-policy`;
  router.get('/servers/:serverId/instances/:name/snapshot-policy/options',wrap(async(req,res)=>{res.set('Cache-Control','no-store');res.json(await reviewedRequest(req.dashboard,snapshotPolicyPath(req.params.serverId,req.params.name)+'/options'));}));
  router.post('/servers/:serverId/instances/:name/snapshot-policy/preview',wrap(async(req,res)=>{
    for(const[id,r]of snapshotPolicyReviews)if(r.expires<=clock())snapshotPolicyReviews.delete(id);
    if(snapshotPolicyReviews.size>=100||[...snapshotPolicyReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending snapshot policy reviews',429);
    const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const intent=Object.fromEntries(['schedule','expiry'].map(k=>[k,req.body?.[k]])),review=await reviewedRequest(req.dashboard,snapshotPolicyPath(serverId,name)+'/preview',{method:'POST',body:JSON.stringify(intent)});
    if(review.instance?.name!==name||!review.instance.uuid||typeof review.revision!=='string'||!review.after||!Array.isArray(review.changes))fail('Snapshot policy review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;snapshotPolicyReviews.set(reviewId,{session:req.dashboard,serverId,name,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {revision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/instances/:name/snapshot-policy',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=snapshotPolicyReviews.get(req.body?.reviewId);
    if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.expires<=clock())fail('Snapshot policy review expired or does not match; review again',409);
    if(req.body.confirmName!==name)fail('Confirm the exact instance name');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const r=ticket.review,body={...Object.fromEntries(['schedule','expiry'].map(k=>[k,r.after[k]])),expectedUuid:r.instance.uuid,revision:r.revision,confirmName:name};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'snapshot-policy',serverId,instanceName:name,body},async s=>{if(ticket.expires<=clock())fail('Snapshot policy review expired before execution',409);await reviewedRequest(s,snapshotPolicyPath(serverId,name),{method:'POST',body:JSON.stringify(body),timeoutMs:90000});return {message:'Snapshot policy confirmed. Existing snapshot expiry dates are unchanged.'};}));
  }));
  const snapshotExpiryPath=(server,name)=>`${path(server,name)}/snapshot-expiry`;
  router.post('/servers/:serverId/instances/:name/snapshot-expiry/options',wrap(async(req,res)=>{res.set('Cache-Control','no-store');res.json(await reviewedRequest(req.dashboard,snapshotExpiryPath(req.params.serverId,req.params.name)+'/options',{method:'POST',body:JSON.stringify({snapshotName:req.body?.snapshotName})}));}));
  router.post('/servers/:serverId/instances/:name/snapshot-expiry/preview',wrap(async(req,res)=>{
    for(const[id,r]of snapshotExpiryReviews)if(r.expires<=clock())snapshotExpiryReviews.delete(id);
    if(snapshotExpiryReviews.size>=100||[...snapshotExpiryReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending snapshot expiry reviews',429);
    const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const intent=Object.fromEntries(['snapshotName','expiresAt'].map(k=>[k,req.body?.[k]])),review=await reviewedRequest(req.dashboard,snapshotExpiryPath(serverId,name)+'/preview',{method:'POST',body:JSON.stringify(intent)});
    if(review.instance?.name!==name||!review.instance.uuid||typeof review.revision!=='string'||review.snapshotName!==intent.snapshotName||review.expiresAt!==intent.expiresAt)fail('Snapshot expiry review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;snapshotExpiryReviews.set(reviewId,{session:req.dashboard,serverId,name,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {revision,...publicReview}=review;res.json({...publicReview,reviewId,reviewExpiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/instances/:name/snapshot-expiry',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=snapshotExpiryReviews.get(req.body?.reviewId);
    if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.expires<=clock())fail('Snapshot expiry review expired or does not match; review again',409);
    if(req.body.confirmName!==name||req.body.confirmSnapshot!==ticket.review.snapshotName)fail('Confirm the exact instance and snapshot names');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const r=ticket.review,body={...Object.fromEntries(['snapshotName','expiresAt'].map(k=>[k,r[k]])),expectedUuid:r.instance.uuid,revision:r.revision,confirmName:name,confirmSnapshot:r.snapshotName};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'snapshot-expiry',serverId,instanceName:name,body},async s=>{if(ticket.expires<=clock())fail('Snapshot expiry review expired before execution',409);await reviewedRequest(s,snapshotExpiryPath(serverId,name),{method:'POST',body:JSON.stringify(body),timeoutMs:90000});return {message:'Snapshot expiry confirmed. Other snapshots and the instance schedule are unchanged.'};}));
  }));
  const runsPath=serverId=>`/api/servers/${enc(serverId)}/topology/maintenance-runs`;
  router.get('/servers/:serverId/topology/maintenance-runs',wrap(async(req,res)=>{const data=await req.dashboard.control.request(runsPath(req.params.serverId)+'?summary=1');if(!Array.isArray(data)||data.length>50)fail('Maintenance history is unavailable.',502);res.set('Cache-Control','no-store').json(data.map(r=>runView(r,{summary:true})));}));
  router.get('/servers/:serverId/topology/maintenance-runs/:runId',wrap(async(req,res)=>{res.set('Cache-Control','no-store').json(runView(await req.dashboard.control.request(runsPath(req.params.serverId)+'/'+enc(runId(req.params.runId)))));}));
  router.post('/servers/:serverId/topology/maintenance-runs',wrap(async(req,res)=>{const body=baselineRequest(req.body);let result;try{result=await reviewedRequest(req.dashboard,runsPath(req.params.serverId),{method:'POST',body:JSON.stringify(body),timeoutMs:25000});}catch(e){if(e.status===404)fail('Update Incus Control before recording maintenance baselines.',409);throw e;}res.status(201).set('Cache-Control','no-store').json(runView(result));}));
  router.post('/servers/:serverId/topology/maintenance-runs/:runId/verify',wrap(async(req,res)=>{const expectedVerificationAt=req.body?.expectedVerificationAt;if(!(expectedVerificationAt===null||typeof expectedVerificationAt==='string'&&expectedVerificationAt.length<=100))fail('Supply the previous verification timestamp.');const base=runsPath(req.params.serverId)+'/'+enc(runId(req.params.runId)),record=runView(await req.dashboard.control.request(base));if(record.schemaVersion!==2)fail('Update Incus Control before verifying maintenance runs.',409);if(record.connectionState!=='matches')fail('The registered endpoint or certificate changed; this run cannot be compared reliably.',409);res.set('Cache-Control','no-store').json(runView(await reviewedRequest(req.dashboard,base+'/verify',{method:'POST',body:JSON.stringify({expectedVerificationAt}),timeoutMs:25000})));}));
  router.put('/servers/:serverId/topology/maintenance-runs/:runId/notes',wrap(async(req,res)=>{const body=notesRequest(req.body),base=runsPath(req.params.serverId)+'/'+enc(runId(req.params.runId)),record=runView(await req.dashboard.control.request(base));if(record.schemaVersion!==2)fail('Update Incus Control before saving preparation checks.',409);res.set('Cache-Control','no-store').json(runView(await reviewedRequest(req.dashboard,base+'/notes',{method:'PUT',body:JSON.stringify(body)})));}));
  const serviceReviews=new Map();
  router.get('/servers/:serverId/topology/services',wrap(async(req,res)=>{res.set('Cache-Control','no-store').json(await serviceChoices(req.dashboard.control,req.params.serverId));}));
  router.post('/servers/:serverId/topology/services/preview',wrap(async(req,res)=>{
    for(const[id,r]of serviceReviews)if(r.expires<=clock())serviceReviews.delete(id);
    if(serviceReviews.size>=50||[...serviceReviews.values()].filter(r=>r.session===req.dashboard&&!r.requestId).length>=5)fail('Too many service reviews. Finish a pending review or wait for earlier reviews to expire.',429);
    const serverId=req.params.serverId,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection is no longer registered',409);
    const inventory=await serviceChoices(req.dashboard.control,serverId),change=serviceChange(req.body,inventory),reviewId=randomUUID(),expires=clock()+300000;
    serviceReviews.set(reviewId,{session:req.dashboard,serverId,change,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    res.set('Cache-Control','no-store').json({...change,reviewId,expiresAt:new Date(expires).toISOString(),choices:inventory.choices});
  }));
  router.post('/servers/:serverId/topology/services/apply',wrap(async(req,res)=>{
    const ticket=serviceReviews.get(req.body?.reviewId),serverId=req.params.serverId;
    if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.expires<=clock())fail('Service review expired or does not match. Review again.',409);
    const change=ticket.change;if(req.body.confirmLabel!==(change.after||change.before).label)fail('Confirm the exact service label.');
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
    if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed. Review again.',409);
    ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:change.action+'-topology-service',serverId,resourceKey:'topology-services',body:change,intent:{declarationLabel:(change.after||change.before).label,serviceId:change.id}},async session=>{
      if(ticket.expires<=clock())fail('Service review expired before execution',409);
      if((await declarationView(session.control,serverId)).revision!==change.revision)fail('Declarations changed. Reload and review again.',409);
      const base=`/api/servers/${enc(serverId)}/topology/services`,url=change.action==='create'?base:base+'/'+enc(change.id);
      await reviewedRequest(session,url,{method:{create:'POST',update:'PUT',delete:'DELETE'}[change.action],body:JSON.stringify({...change.after,expectedRevision:change.revision})});
      return{message:'Service declaration '+(change.after||change.before).label+' '+({create:'created',update:'updated',delete:'deleted'}[change.action])+'. Infrastructure was unchanged.'};
    }));
  }));
  const insights=createInsightsReader({clock});
  router.get('/servers/:serverId/topology/maintenance-preview',wrap(async(req,res)=>{const options=maintenanceOptions(req.query);res.set('Cache-Control','no-store').json(await readMaintenancePreview(req.dashboard.control,req.params.serverId,options,clock()));}));
  router.get('/servers/:serverId/topology/failure-simulation',wrap(async(req,res)=>{const options=failureOptions(req.query);res.set('Cache-Control','no-store').json(await readFailureSimulation(req.dashboard.control,req.params.serverId,options));}));
  router.get('/servers/:serverId/topology/failure-readiness',wrap(async(req,res)=>{res.set('Cache-Control','no-store').json(await readFailureReadiness(req.dashboard.control,req.params.serverId));}));
  router.get('/servers/:serverId/topology',wrap(async(req,res)=>{res.set('Cache-Control','no-store').json(await readTopology(req.dashboard.control,req.params.serverId));}));
  router.get('/servers/:serverId/insights',wrap(async(req,res)=>{res.set('Cache-Control','no-store');res.json(await insights.get(req.dashboard,req.params.serverId,{force:req.query.refresh==='1'}));}));
  router.put('/servers/:serverId/recommendations/:key',wrap(async(req,res)=>{
    const {serverId,key}=req.params,status=req.body?.status;
    if(!['open','dismissed'].includes(status)||!key||key.length>300||/[\x00-\x1f\x7f]/.test(key))fail('Choose Dismiss or Reopen for a current recommendation');
    const data=await insights.get(req.dashboard,serverId);
    if(data.confidence.status!=='connected'||data.recommendations.status!=='connected')fail('Recommendation data is unavailable; refresh before changing its visibility',503);
    if(!data.confidence.data.recommendations.some(r=>r.id===key))fail('Recommendation no longer appears in the current advice; refresh first',409);
    await reviewedRequest(req.dashboard,'/api/operations/recommendations/'+enc(key),{method:'PUT',body:JSON.stringify({serverId,status})});
    insights.invalidate(req.dashboard,serverId);res.json({ok:true,status});
  }));
  const imageCleanupPath=server=>`${path(server)}/image-cleanup`;
  router.get('/servers/:serverId/image-cleanup/options',wrap(async(req,res)=>{res.set('Cache-Control','no-store');res.json(await reviewedRequest(req.dashboard,imageCleanupPath(req.params.serverId)+'/options',{timeoutMs:30000}));}));
  router.post('/servers/:serverId/image-cleanup/preview',wrap(async(req,res)=>{
    for(const[id,r]of imageCleanupReviews)if(r.expires<=clock())imageCleanupReviews.delete(id);
    if(imageCleanupReviews.size>=100||[...imageCleanupReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending image cleanup reviews',429);
    const {serverId}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const review=await reviewedRequest(req.dashboard,imageCleanupPath(serverId)+'/preview',{method:'POST',body:'{}',timeoutMs:30000});
    if(typeof review.revision!=='string'||!Array.isArray(review.candidates)||!review.candidates.length||review.candidates.length>100||review.candidates.some(i=>typeof i.fingerprint!=='string'||!/^[a-f0-9]{64}$/.test(i.fingerprint)))fail('Image cleanup review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;imageCleanupReviews.set(reviewId,{session:req.dashboard,serverId,review,expires,connection:{name:target.name,apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {revision,...publicReview}=review;res.json({...publicReview,connectionName:target.name,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/image-cleanup',wrap(async(req,res)=>{
    const {serverId}=req.params,ticket=imageCleanupReviews.get(req.body?.reviewId);
    if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.expires<=clock())fail('Image cleanup review expired or does not match; review again',409);
    if(req.body.confirmName!==ticket.connection.name)fail('Confirm the exact connection name');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.name!==ticket.connection.name||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const body={revision:ticket.review.revision,fingerprints:ticket.review.candidates.map(i=>i.fingerprint),confirmServerId:serverId};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'image-cleanup',serverId,resourceKey:'image-cleanup',body},async s=>{
      if(ticket.expires<=clock())fail('Image cleanup review expired before execution',409);
      const result=await reviewedRequest(s,imageCleanupPath(serverId),{method:'POST',body:JSON.stringify(body),timeoutMs:300000});
      return {message:`Image cleanup confirmed: ${result.removed} cached image(s) removed. Instances and snapshots were retained; image sizes do not guarantee reclaimed space.`};
    }));
  }));
  // Golden images: publish an instance's disk as a local image, optionally saved as a template.
  const publishPath=(server,name)=>`${path(server,name)}/publish-image`;
  const ALIAS=/^[a-z0-9][a-z0-9._-]{0,62}$/,SIZE=/^[1-9]\d*(?:MiB|GiB|TiB|MB|GB|TB)$/;
  router.post('/servers/:serverId/instances/:name/publish-image/preview',wrap(async(req,res)=>{
    for(const[id,r]of publishReviews)if(r.expires<=clock())publishReviews.delete(id);
    if(publishReviews.size>=100||[...publishReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending image reviews',429);
    const {serverId,name}=req.params,alias=req.body?.alias;if(typeof alias!=='string'||!ALIAS.test(alias))fail('Image name: lowercase letters, numbers, dots, dashes or underscores, starting with a letter or number (up to 63).');
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const review=await reviewedRequest(req.dashboard,publishPath(serverId,name)+'/preview',{method:'POST',body:JSON.stringify({alias}),timeoutMs:30000});
    if(review?.instance?.name!==name||typeof review.instance.uuid!=='string'||review.alias!==alias||typeof review.settings!=='object')fail('Image review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;publishReviews.set(reviewId,{session:req.dashboard,serverId,name,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const t=(v,n=100)=>typeof v==='string'?v.slice(0,n):null;
    res.set('Cache-Control','no-store').json({reviewId,expiresAt:new Date(expires).toISOString(),connectionName:target.name,alias,aliasTaken:review.aliasTaken===true,windows:review.windows===true,rootSize:t(review.rootSize,20),
      instance:{name,type:t(review.instance.type,20),status:t(review.instance.status,20),location:t(review.instance.location),os:t(review.instance.os),release:t(review.instance.release)},settings:review.settings,
      templateId:(await checkTemplateFree(alias))?alias:null});
  }));
  async function checkTemplateFree(id){return /^[a-z][a-z0-9-]{0,63}$/.test(id)&&!builtinTemplates.some(t=>t.id===id)&&!await customTemplates.get(id);}
  router.post('/servers/:serverId/instances/:name/publish-image',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=publishReviews.get(req.body?.reviewId);
    if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.expires<=clock())fail('Image review expired or does not match; review again',409);
    if(req.body.confirmName!==name)fail('Type the instance name to confirm');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    if(ticket.review.aliasTaken)fail(`An image named ${ticket.review.alias} already exists. Choose another name.`,409);
    const description=req.body.description??'';if(typeof description!=='string'||description.length>500)fail('Description: up to 500 characters');
    const prepare=req.body.prepare!==false;if(prepare&&ticket.review.windows)fail('Preparation supports Linux guests only. Publish without preparation.');
    let template=null;
    if(req.body.template){
      const tt=req.body.template,id=tt.id,tname=typeof tt.name==='string'?tt.name.trim():'';
      if(typeof id!=='string'||!/^[a-z][a-z0-9-]{0,63}$/.test(id))fail('Template id: a lowercase slug starting with a letter');
      if(!tname||tname.length>200)fail('Template name is required');
      await checkTemplateId(id);
      const st=ticket.review.settings,spec={image:ticket.review.alias,imageSource:'local',type:st.type==='virtual-machine'?'virtual-machine':'container',profiles:Array.isArray(st.profiles)&&st.profiles.length?st.profiles:['default']};
      if(Number.isInteger(st.cpu))spec.cpu=st.cpu;if(typeof st.memory==='string'&&SIZE.test(st.memory))spec.memory=st.memory;if(typeof ticket.review.rootSize==='string'&&SIZE.test(ticket.review.rootSize))spec.disk=ticket.review.rootSize;if(typeof st.network==='string'&&st.network)spec.network=st.network;
      template={id,name:tname,description:description||`Copies of ${name}, from the image ${ticket.review.alias}.`,category:'Golden images',icon:'◆',difficulty:'beginner',spec,...(spec.type==='container'&&Array.isArray(st.ports)&&st.ports.length?{ports:st.ports}:{}),origin:{serverId,instance:name}};
      validateTemplate(template);
    }
    const body={alias:ticket.review.alias,uuid:ticket.review.instance.uuid,description,prepare};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'publish-image',serverId,instanceName:name,body:{...body,template},intent:{alias:body.alias}},async s=>{
      if(ticket.expires<=clock())fail('Image review expired before execution',409);
      const r=await reviewedRequest(s,publishPath(serverId,name),{method:'POST',body:JSON.stringify(body),timeoutMs:3600000});
      const lines=Array.isArray(r?.report)?r.report.filter(l=>typeof l==='string').slice(0,30).map(l=>l.slice(0,300)):[];
      let saved='';
      if(template){try{const final={...template,origin:{...template.origin,...(typeof r.fingerprint==='string'&&/^[a-f0-9]{64}$/.test(r.fingerprint)?{fingerprint:r.fingerprint}:{}),publishedAt:new Date(clock()).toISOString()}};validateTemplate(final);await checkTemplateId(final.id);await customTemplates.add(final);saved=` Saved the template ${final.name}.`;}catch(e){saved=` The template was not saved: ${e.expose?e.message:'unexpected error'}. Create it from the image later.`;}}
      const left=Array.isArray(r?.leftovers)&&r.leftovers.length?` Remove by hand: ${r.leftovers.slice(0,5).join(', ')}.`:'';
      return {message:`Published image ${body.alias}.${saved}${left} ${lines.join(' ')}`.trim().slice(0,4000)};
    }));
  }));
  router.get('/servers/:serverId/images/published',wrap(async(req,res)=>{
    const rows=await reviewedRequest(req.dashboard,`${path(req.params.serverId)}/images/published`,{timeoutMs:30000});if(!Array.isArray(rows))fail('Published images unavailable',502);
    const custom=await customTemplates.list(),t=(v,n=200)=>typeof v==='string'?v.slice(0,n):'';
    res.set('Cache-Control','no-store').json(rows.slice(0,500).filter(i=>/^[a-f0-9]{64}$/.test(i?.fingerprint||'')).map(i=>({alias:t(i.alias,63),fingerprint:i.fingerprint,type:t(i.type,20),description:t(i.description,500),source:t(i.source,63),publishedBy:t(i.publishedBy,100),prepared:i.prepared===true,size:Number.isFinite(i.size)?i.size:0,uploadedAt:t(i.uploadedAt,40),
      templates:custom.filter(c=>c.spec?.imageSource==='local'&&c.origin?.serverId===req.params.serverId&&c.spec.image===i.alias).map(c=>({id:c.id,name:c.name}))})));
  }));
  router.delete('/servers/:serverId/images/published/:fingerprint',wrap(async(req,res)=>{
    const {serverId,fingerprint}=req.params;if(!/^[a-f0-9]{64}$/.test(fingerprint))fail('Invalid image fingerprint');
    const rows=await reviewedRequest(req.dashboard,`${path(serverId)}/images/published`,{timeoutMs:30000}),image=Array.isArray(rows)&&rows.find(i=>i.fingerprint===fingerprint);
    if(!image)fail('Published image not found',404);if(req.body?.confirmName!==(image.alias||fingerprint.slice(0,12)))fail('Type the image name to delete it');
    await reviewedRequest(req.dashboard,`${path(serverId)}/images/${fingerprint}`,{method:'DELETE',timeoutMs:120000});req.dashboard.cache=null;
    {const at=new Date(clock()).toISOString();await jobs.add({id:randomUUID(),kind:'delete-image',serverId,instanceName:`image:${image.alias||fingerprint.slice(0,12)}`,username:req.dashboard.user.username,status:'succeeded',deployedAt:at,finishedAt:at,message:`Deleted the published image ${image.alias||fingerprint.slice(0,12)}. Instances built from it are not affected.`}).catch(()=>{});}
    res.json({ok:true});
  }));
  const nicPath=(server,name)=>`${path(server,name)}/network-interfaces`;
  router.get('/servers/:serverId/instances/:name/network-interfaces/options',wrap(async(req,res)=>res.json(await reviewedRequest(req.dashboard,nicPath(req.params.serverId,req.params.name)+'/options',{timeoutMs:30000}))));
  router.post('/servers/:serverId/instances/:name/network-interfaces/preview',wrap(async(req,res)=>{
    for(const[id,r]of nicReviews)if(r.expires<=clock())nicReviews.delete(id);
    if(nicReviews.size>=100||[...nicReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending NIC reviews',429);
    const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const intent=Object.fromEntries(['action','key','interfaceName','network'].map(k=>[k,req.body?.[k]]));
    const review=await reviewedRequest(req.dashboard,nicPath(serverId,name)+'/preview',{method:'POST',body:JSON.stringify(intent),timeoutMs:30000});
    if(review.instance?.name!==name||!review.instance.uuid||typeof review.revision!=='string'||review.action!==intent.action||review.key!==intent.key)fail('NIC review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;nicReviews.set(reviewId,{session:req.dashboard,serverId,name,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {revision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/instances/:name/network-interfaces',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=nicReviews.get(req.body?.reviewId);
    if(!ticket||ticket.session!==req.dashboard||ticket.expires<=clock()||ticket.serverId!==serverId||ticket.name!==name)fail('NIC review expired or does not match; review again',409);
    if(req.body.confirmName!==name||req.body.confirmDevice!==ticket.review.key)fail('Confirm the exact instance and device names');
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('NIC review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const r=ticket.review,body={action:r.action,key:r.key,interfaceName:r.interfaceName,network:r.network,expectedUuid:r.instance.uuid,revision:r.revision,confirmName:name,confirmDevice:r.key};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:r.action+'-nic',serverId,instanceName:name,body},async s=>{
      if(ticket.expires<=clock())fail('NIC review expired before execution',409);
      await reviewedRequest(s,nicPath(serverId,name),{method:'POST',body:JSON.stringify(body),timeoutMs:90000});
      return {message:'Network interface '+(r.action==='add'?'addition':'removal')+' confirmed. Instance remains stopped; guest configuration and connectivity require verification.'};
    }));
  }));
  async function checkpointApply(session,url,body){
    try{return await reviewedRequest(session,url,{method:'POST',body:JSON.stringify(body),timeoutMs:90000});}
    catch(error){
      if(error.status===404)throw Object.assign(new Error('Control did not expose the reviewed snapshot endpoint or could not find its target. Check the Control build and snapshot inventory before a new review. This attempt was not retried.'),{statusCode:409,upstreamStatus:404,expose:true});
      throw error;
    }
  }
  const checkpointPath=(server,name)=>`${path(server,name)}/checkpoints`;
  router.get('/servers/:serverId/instances/:name/checkpoints/options',wrap(async(req,res)=>res.json(await reviewedRequest(req.dashboard,checkpointPath(req.params.serverId,req.params.name)+'/options',{timeoutMs:30000}))));
  router.post('/servers/:serverId/instances/:name/checkpoints/preview',wrap(async(req,res)=>{
    for(const[id,r]of checkpointReviews)if(r.expires<=clock())checkpointReviews.delete(id);
    if(checkpointReviews.size>=100||[...checkpointReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending snapshot reviews; wait for one to expire',429);
    const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(v=>v.id===serverId);if(!target)fail('Connection not found',404);
    const review=await reviewedRequest(req.dashboard,checkpointPath(serverId,name)+'/preview',{method:'POST',body:JSON.stringify({snapshotName:req.body?.snapshotName}),timeoutMs:30000});
    if(review.instance?.name!==name||!review.instance.uuid||typeof review.revision!=='string'||review.snapshotName!==req.body.snapshotName)fail('Snapshot review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;checkpointReviews.set(reviewId,{session:req.dashboard,serverId,name,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {revision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/instances/:name/checkpoints',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=checkpointReviews.get(req.body?.reviewId);
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.review.action)fail('Snapshot review expired or does not match; review again',409);
    if(req.body.confirmName!==name)fail('Confirm the exact instance name');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(v=>v.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const body={snapshotName:ticket.review.snapshotName,expectedUuid:ticket.review.instance.uuid,revision:ticket.review.revision,confirmName:name};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'create-snapshot',serverId,instanceName:name,body,intent:{snapshotName:ticket.review.snapshotName,expectedUuid:ticket.review.instance.uuid}},async session=>{
      if(ticket.expires<=clock())fail('Snapshot review expired before execution',409);
      await checkpointApply(session,checkpointPath(serverId,name),body);
      return {message:'Local disk snapshot confirmed. Application consistency and restore verification remain unconfirmed; separate backups are still required.'};
    }));
  }));
  router.post('/servers/:serverId/instances/:name/checkpoints/action-preview',wrap(async(req,res)=>{
    for(const[id,r]of checkpointReviews)if(r.expires<=clock())checkpointReviews.delete(id);
    if(checkpointReviews.size>=100||[...checkpointReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending snapshot reviews',429);
    const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(v=>v.id===serverId);if(!target)fail('Connection not found',404);
    const intent={action:req.body?.action,snapshotName:req.body?.snapshotName};
    if(!['restore','delete'].includes(intent.action)||!segment(intent.snapshotName))fail('Invalid snapshot action');
    const review=await reviewedRequest(req.dashboard,checkpointPath(serverId,name)+'/action-preview',{method:'POST',body:JSON.stringify(intent),timeoutMs:30000});
    if(review.instance?.name!==name||!review.instance.uuid||typeof review.revision!=='string'||review.action!==intent.action||review.snapshotName!==intent.snapshotName)fail('Snapshot action review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;checkpointReviews.set(reviewId,{session:req.dashboard,serverId,name,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {revision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/instances/:name/checkpoints/action',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=checkpointReviews.get(req.body?.reviewId);
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||!['restore','delete'].includes(ticket.review.action))fail('Snapshot action review expired or does not match; review again',409);
    if(req.body.confirmName!==name||req.body.confirmSnapshot!==ticket.review.snapshotName)fail('Confirm the exact instance and snapshot names');
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(v=>v.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const body={action:ticket.review.action,snapshotName:ticket.review.snapshotName,expectedUuid:ticket.review.instance.uuid,revision:ticket.review.revision,confirmName:name,confirmSnapshot:ticket.review.snapshotName};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:body.action+'-snapshot',serverId,instanceName:name,body},async session=>{
      if(ticket.expires<=clock())fail('Snapshot action review expired before execution',409);
      await checkpointApply(session,checkpointPath(serverId,name)+'/action',body);
      return {message:body.action==='restore'?'Incus restore operation confirmed; instance remains stopped. Verify configuration and application data before starting.':'Selected snapshot deletion confirmed. Other recovery points and the instance were retained.'};
    }));
  }));
  const bridgePath=server=>`${path(server)}/network-bridges`;
  router.get('/servers/:serverId/network-bridges/options',wrap(async(req,res)=>res.json(await reviewedRequest(req.dashboard,bridgePath(req.params.serverId)+'/options'))));
  router.post('/servers/:serverId/network-bridges/preview',wrap(async(req,res)=>{
    for(const[id,r]of bridgeReviews)if(r.expires<=clock())bridgeReviews.delete(id);
    if(bridgeReviews.size>=100||[...bridgeReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending network reviews; wait for an earlier review to expire',429);
    const serverId=req.params.serverId,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const intent=Object.fromEntries(['name','description','ipv4','nat','dhcp','mtu'].map(k=>[k,req.body?.[k]]));
    const review=await reviewedRequest(req.dashboard,bridgePath(serverId)+'/preview',{method:'POST',body:JSON.stringify(intent)});
    if(!review.spec||typeof review.revision!=='string'||!Array.isArray(review.members))fail('Bridge review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;
    bridgeReviews.set(reviewId,{session:req.dashboard,serverId,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {revision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/network-bridges',wrap(async(req,res)=>{
    const ticket=bridgeReviews.get(req.body?.reviewId),serverId=req.params.serverId;
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard||ticket.serverId!==serverId)fail('Bridge review expired or does not match this session; review again',409);
    if(req.body.confirmName!==ticket.review.spec.name)fail('Confirm the exact bridge name');
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('This review has already been submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const body={...ticket.review.spec,revision:ticket.review.revision,confirmName:ticket.review.spec.name};ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'create-bridge',serverId,instanceName:`network:${body.name}`,resourceKey:'network-create',body,intent:{name:body.name}},async session=>{
      if(ticket.expires<=clock())fail('Bridge review expired before execution; review again',409);
      await reviewedRequest(session,bridgePath(serverId),{method:'POST',body:JSON.stringify(body),timeoutMs:90000});
      return {message:'Managed bridge Created. No instances or profiles were attached; verify connectivity before using it.'};
    }));
  }));
  const profilePath=(server,name)=>`${path(server)}/profiles/${enc(name)}/limits`;
  router.get('/servers/:serverId/profile-limits/:name',wrap(async(req,res)=>res.json(await req.dashboard.control.request(profilePath(req.params.serverId,req.params.name)))));
  router.post('/servers/:serverId/profile-limits/:name/preview',wrap(async(req,res)=>{
    for(const[id,r]of profileReviews)if(r.expires<=clock())profileReviews.delete(id);
    if(profileReviews.size>=100||[...profileReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending reviews; wait for an earlier review to expire',429);
    const {serverId,name}=req.params;
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(v=>v.id===serverId);if(!target)fail('Connection not found',404);
    const intent=Object.fromEntries(['description','cpu','memory'].map(k=>[k,req.body?.[k]]));
    const review=await req.dashboard.control.request(profilePath(serverId,name)+'/preview',{method:'POST',body:JSON.stringify(intent)});
    if(review.name!==name||!review.after||!Array.isArray(review.changes)||!Array.isArray(review.references))fail('Profile review unavailable',503);
    const reviewId=randomUUID(),expires=clock()+300000;
    profileReviews.set(reviewId,{session:req.dashboard,serverId,name,review,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {etag,referencesRevision,...publicReview}=review;res.json({...publicReview,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.put('/servers/:serverId/profile-limits/:name',wrap(async(req,res)=>{
    const ticket=profileReviews.get(req.body?.reviewId),{serverId,name}=req.params;
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name)fail('Profile review expired or does not match this session; review again',409);
    if(req.body.confirmName!==name)fail('Confirm the exact profile name');
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('This review has already been submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(v=>v.id===serverId);
    if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    const body={...ticket.review.after,etag:ticket.review.etag,referencesRevision:ticket.review.referencesRevision,confirmName:name};
    ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'profile-limits',serverId,instanceName:`profile:${name}`,body},async session=>{
      if(ticket.expires<=clock())fail('Profile review expired before execution; review again',409);
      await session.control.request(profilePath(serverId,name),{method:'PUT',body:JSON.stringify(body),timeoutMs:90000});
      return {message:'Profile resources updated. Instance-specific settings and later profiles can override these limits; guest health is not verified.'};
    }));
  }));
  const poolPath=(server,name='')=>`${path(server)}/storage-pools${name?`/${enc(name)}`:''}`;
  router.get('/servers/:serverId/storage-pools/options',wrap(async(req,res)=>{
    const inv=await infrastructureInventory(req.dashboard.control,req.params.serverId,clock);
    res.json({clustered:inv.clusterEnabled,available:inv.resourcesStatus==='connected'&&inv.clusterStatus==='connected'&&inv.clusterEnabled===false,drivers:POOL_DRIVERS,pools:inv.pools.map(p=>p.name)});
  }));
  router.post('/servers/:serverId/storage-pools/preview',wrap(async(req,res)=>{
    for(const[id,r]of poolReviews)if(r.expires<=clock())poolReviews.delete(id);
    if(poolReviews.size>=100||[...poolReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending storage reviews; wait for an earlier review to expire',429);
    const serverId=req.params.serverId,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const inv=await infrastructureInventory(req.dashboard.control,serverId,clock);
    if(inv.resourcesStatus!=='connected'||inv.clusterStatus!=='connected')fail('Storage inventory is unavailable; try again',503);
    if(inv.clusterEnabled)fail('Clustered servers need per-member pool settings; manage pools in Control',409);
    const intent=req.body||{};let state;const readPool=async()=>{if(!segment(intent.name))fail('Invalid pool name');return reviewedRequest(req.dashboard,poolPath(serverId,intent.name));};
    const spec=intent.action==='grow'?growSpec(intent,await readPool()):intent.action==='delete'?(raw=>(state=deleteState(raw),deleteSpec(intent,raw)))(await readPool()):intent.action==='create'?createSpec(intent,inv.pools.map(p=>p.name)):fail('Unknown storage action');
    const reviewId=randomUUID(),expires=clock()+300000;
    poolReviews.set(reviewId,{session:req.dashboard,serverId,spec,state,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    res.json({spec,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/storage-pools',wrap(async(req,res)=>{
    const ticket=poolReviews.get(req.body?.reviewId),serverId=req.params.serverId;
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard||ticket.serverId!==serverId)fail('Storage review expired or does not match this session; review again',409);
    const {spec}=ticket;if(req.body.confirmName!==spec.name)fail('Confirm the exact pool name');
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('This review has already been submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    if(spec.action==='delete'&&req.body.acknowledge!==true)fail('Acknowledge that the pool and its data will be destroyed');
    ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:`${spec.action}-pool`,serverId,instanceName:`pool:${spec.name}`,resourceKey:`pool:${spec.name}`,body:spec,intent:{name:spec.name,size:spec.size||null,currentSize:spec.currentSize||null}},async session=>{
      if(ticket.expires<=clock())fail('Storage review expired before execution; review again',409);
      if(spec.action==='create'){
        await reviewedRequest(session,poolPath(serverId),{method:'POST',body:JSON.stringify({driver:spec.driver,name:spec.name,description:spec.description,values:spec.size?{size:spec.size}:{}}),timeoutMs:90000});
        return {message:'Storage pool created. Nothing was attached; verify capacity before assigning it to profiles or instances.'};
      }
      const raw=await reviewedRequest(session,poolPath(serverId,spec.name));
      if(spec.action==='delete'){
        if(deleteState(raw)!==ticket.state)fail('The pool or its references changed since review; review again',409);
        await reviewedRequest(session,poolPath(serverId,spec.name),{method:'DELETE',timeoutMs:90000});
        return {message:'Storage pool deleted. Verify no host data you still need lived on its backing file or device.'};
      }
      if(raw.config?.size!==spec.currentSize)fail('Pool size changed since review; review again',409);
      // Control's PUT would blank the description if it were omitted.
      await reviewedRequest(session,poolPath(serverId,spec.name),{method:'PUT',body:JSON.stringify({driver:spec.driver,description:raw.description||'',values:{size:spec.size}}),timeoutMs:90000});
      return {message:'Storage pool size increased. Pools cannot be shrunk; check free space on the host and the pool status.'};
    }));
  }));
  const networkPath=(server,name)=>`${path(server)}/networks/${enc(name)}`;
  // Connection Doctor: Control's staged connection check, bounded for the browser.
  router.post('/servers/:serverId/connection-doctor',wrap(async(req,res)=>{
    const name=req.body?.instanceName;if(name!==undefined&&!segment(name))fail('Choose a valid instance');
    const raw=await reviewedRequest(req.dashboard,`${path(req.params.serverId)}/connection-diagnostics`,{method:'POST',body:JSON.stringify(name?{instanceName:name}:{}),timeoutMs:120000}),t=(v,n=300)=>typeof v==='string'?v.slice(0,n):'';
    if(raw?.schemaVersion!==1||!Array.isArray(raw.stages)||raw.stages.length>20)fail('Connection Doctor report unavailable',502);
    res.set('Cache-Control','no-store').json({startedAt:t(raw.startedAt,40),completedAt:t(raw.completedAt,40),stages:raw.stages.map(s=>({id:t(s?.id,40),label:t(s?.label,80),status:['passed','failed','warning','skipped'].includes(s?.status)?s.status:'warning',summary:t(s?.summary,500),code:t(s?.code,60)||null,nextAction:t(s?.nextAction,500)||null,durationMs:Number.isFinite(s?.durationMs)?s.durationMs:null}))});
  }));
  // Ceph health: read-only, bounded projection of Control's normalised view.
  router.get('/servers/:serverId/ceph/health',wrap(async(req,res)=>{
    const raw=await reviewedRequest(req.dashboard,`${path(req.params.serverId)}/ceph/health`,{timeoutMs:30000}),t=(v,n=200)=>typeof v==='string'?v.slice(0,n):'',n=v=>Number.isFinite(v)?v:0;
    res.set('Cache-Control','no-store').json(raw?.configured!==true?{configured:false}:raw.reachable!==true?{configured:true,reachable:false,error:t(raw.error)}:{configured:true,reachable:true,overallStatus:t(raw.overallStatus,20),
      checks:(Array.isArray(raw.checks)?raw.checks:[]).slice(0,100).map(c=>({code:t(c?.code,80),severity:t(c?.severity,20),message:t(c?.message,500)})),
      osds:{up:n(raw.osds?.up),in:n(raw.osds?.in),total:n(raw.osds?.total)},pgs:{total:n(raw.pgs?.total),activeClean:n(raw.pgs?.activeClean)},
      pools:(Array.isArray(raw.pools)?raw.pools:[]).slice(0,200).map(p=>({name:t(p?.name,128),pgNum:n(p?.pgNum),usedBytes:n(p?.usedBytes),totalBytes:n(p?.totalBytes)}))});
  }));
  // Enable clustering on a standalone server: rotates its certificate and may move its API address.
  const clusterReviews=new Map();
  router.post('/servers/:serverId/cluster/enable/preview',wrap(async(req,res)=>{
    for(const[id,r]of clusterReviews)if(r.expires<=clock())clusterReviews.delete(id);
    if(clusterReviews.size>=50)fail('Too many pending cluster reviews',429);
    const serverId=req.params.serverId,{serverName,httpsAddress=''}=req.body||{};
    if(typeof serverName!=='string'||!/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(serverName))fail('Enter a member name: letters, digits, dots or hyphens');
    if(typeof httpsAddress!=='string'||httpsAddress&&!/^[A-Za-z0-9.:[\]-]{1,253}:\d{1,5}$/.test(httpsAddress))fail('Cluster address must be host:port without a scheme');
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const inv=await infrastructureInventory(req.dashboard.control,serverId,clock);
    if(inv.clusterStatus!=='connected')fail('Cluster state is unavailable; try again',503);if(inv.clusterEnabled)fail('Clustering is already enabled on this connection',409);
    const reviewId=randomUUID(),expires=clock()+300000;clusterReviews.set(reviewId,{session:req.dashboard,serverId,serverName,httpsAddress,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    res.json({reviewId,serverName,httpsAddress:httpsAddress||null,currentApiUrl:target.apiUrl,newApiUrl:httpsAddress?`https://${httpsAddress}`:target.apiUrl,expiresAt:new Date(expires).toISOString(),warnings:[
      'Incus regenerates the server certificate when clustering is enabled. Control re-pins the new fingerprint it observes; verify it independently afterwards (Edit connection shows it).',
      ...(httpsAddress?['The API address changes to the cluster address. Clients and integrations that use the old address must be updated.']:[]),
      'Clustering cannot be disabled again from here. Joining further members is done with incus admin init on each new member.']});
  }));
  router.post('/servers/:serverId/cluster/enable',wrap(async(req,res)=>{
    const serverId=req.params.serverId,ticket=clusterReviews.get(req.body?.reviewId);
    if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.expires<=clock())fail('Cluster review expired or does not match; review again',409);
    if(req.body.confirmName!==ticket.serverName)fail('Type the member name to confirm');if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'enable-cluster',serverId,instanceName:`cluster:${ticket.serverName}`,resourceKey:'cluster',body:{serverName:ticket.serverName,httpsAddress:ticket.httpsAddress},intent:{serverName:ticket.serverName}},async s=>{
      if(ticket.expires<=clock())fail('Cluster review expired before execution',409);
      const r=await reviewedRequest(s,`${path(serverId)}/cluster/enable`,{method:'POST',body:JSON.stringify({serverName:ticket.serverName,httpsAddress:ticket.httpsAddress}),timeoutMs:120000});
      const fp=typeof r?.updated?.fingerprint==='string'?r.updated.fingerprint:null;
      return {message:`Clustering enabled as ${ticket.serverName}.${r?.updated?.apiUrl?` API address is now ${r.updated.apiUrl}.`:''}${fp?` Control re-pinned fingerprint ${fp}; verify it independently.`:''}${r?.fingerprintError?' The new certificate could not be read yet; verify and update the fingerprint with Edit connection.':''}`};
    }));
  }));
  // HAProxy load balancers: Control renders and applies; reviews show the exact file.
  const lbReviews=new Map(),lbPath=(server,name='')=>`${path(server)}/loadbalancers${name?'/'+enc(name):''}`,pause=ms=>new Promise(r=>setTimeout(r,ms));
  router.get('/servers/:serverId/loadbalancers',wrap(async(req,res)=>res.set('Cache-Control','no-store').json(lbListView(await reviewedRequest(req.dashboard,lbPath(req.params.serverId))))));
  router.get('/servers/:serverId/loadbalancers/:name',wrap(async(req,res)=>{if(!lbName(req.params.name))fail('Invalid load balancer');res.set('Cache-Control','no-store').json(lbDetailView(await reviewedRequest(req.dashboard,lbPath(req.params.serverId,req.params.name))));}));
  router.get('/servers/:serverId/loadbalancers/:name/status',wrap(async(req,res)=>{if(!lbName(req.params.name))fail('Invalid load balancer');res.set('Cache-Control','no-store').json(lbStatusView(await reviewedRequest(req.dashboard,lbPath(req.params.serverId,req.params.name)+'/status',{timeoutMs:120000})));}));
  router.post('/servers/:serverId/loadbalancers/preview',wrap(async(req,res)=>{
    const serverId=req.params.serverId,action=req.body?.action;if(!['create','update','delete'].includes(action))fail('Choose create, update or delete');
    for(const[id,r]of lbReviews)if(r.expires<=clock())lbReviews.delete(id);
    if(lbReviews.size>=100||[...lbReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending load balancer reviews; wait for an earlier review to expire',429);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const current=action==='create'?null:lbDetailView(await reviewedRequest(req.dashboard,lbPath(serverId,lbName(req.body?.name)?req.body.name:fail('Invalid load balancer'))));
    if(current?.legacy&&action==='update')fail('Legacy load balancers cannot be edited. Delete it and create a new one.',409);
    const spec=action==='delete'?null:lbSpecInput(action==='create'?req.body?.spec:{frontends:req.body?.spec?.frontends},{create:action==='create'});
    if(action==='create'&&lbListView(await reviewedRequest(req.dashboard,lbPath(serverId))).some(l=>l.name===spec.name))fail('A load balancer with this name already exists',409);
    const rendered=spec?await reviewedRequest(req.dashboard,lbPath(serverId)+'/render',{method:'POST',body:JSON.stringify(spec)}):null;
    if(action==='update'&&rendered.revision===current.revision)fail('No changes to apply',409);
    const name=action==='create'?spec.name:current.name,network=action==='create'?spec.network:current.network,warnings=[];
    if(action!=='delete')warnings.push(`Clients on ${network} reach each frontend at the load balancer's address and listen port. To publish one outside the network, add a port forward to that address.`,'The configuration is validated by HAProxy inside the load balancer before it is reloaded; a rejected configuration leaves the live one unchanged.');
    if(action==='create')warnings.push('Creation downloads a Debian image and installs HAProxy with cloud-init, which needs outbound network access and can take a few minutes.');
    if(action==='delete')warnings.push('The container is stopped and deleted. Port forwards pointing at its address are not removed.');
    const reviewId=randomUUID(),expires=clock()+300000;
    lbReviews.set(reviewId,{session:req.dashboard,serverId,action,name,spec,expectedRevision:current?.revision||null,expectedUuid:current?.instanceUuid||null,newRevision:rendered?.revision||null,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    res.json({reviewId,action,name,network,address:current?.address||spec?.ipv4||null,before:current&&!current.legacy?{revision:current.revision,config:current.config}:null,after:rendered?{revision:rendered.revision,config:rendered.config}:null,frontends:spec?.frontends||current?.frontends||[],warnings,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/loadbalancers',wrap(async(req,res)=>{
    const serverId=req.params.serverId,ticket=lbReviews.get(req.body?.reviewId);
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard||ticket.serverId!==serverId)fail('Load balancer review expired or does not match this session; review again',409);
    if(req.body.confirmName!==ticket.name)fail('Confirm the exact load balancer name');
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('This review has already been submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    ticket.requestId=req.body.requestId;
    const {action,name}=ticket;
    res.status(202).json(await enqueue(req,{kind:`${action}-load-balancer`,serverId,instanceName:name,resourceKey:`lb:${name}`,body:{action,name,revision:ticket.newRevision},intent:{name,revision:ticket.newRevision}},async session=>{
      if(ticket.expires<=clock())fail('Load balancer review expired before execution; review again',409);
      if(action==='delete'){
        await reviewedRequest(session,lbPath(serverId,name),{method:'DELETE',body:JSON.stringify({expectedUuid:ticket.expectedUuid}),timeoutMs:300000});
        if(lbListView(await reviewedRequest(session,lbPath(serverId))).some(l=>l.name===name))fail('The load balancer is still listed; inspect it before retrying.',409);
        return {message:`Load balancer ${name} and its container were deleted.`};
      }
      if(action==='create')await reviewedRequest(session,lbPath(serverId),{method:'POST',body:JSON.stringify(ticket.spec),timeoutMs:300000});
      else await reviewedRequest(session,lbPath(serverId,name),{method:'PUT',body:JSON.stringify({...ticket.spec,expectedRevision:ticket.expectedRevision}),timeoutMs:180000});
      // Follow provisioning (create) or confirm the reload (update) until the live revision matches.
      const deadline=clock()+(action==='create'?900000:120000);
      for(;;){
        const status=lbStatusView(await reviewedRequest(session,lbPath(serverId,name)+'/status',{timeoutMs:120000}));
        if(status.state==='ready'&&status.liveRevision===ticket.newRevision){const down=(status.health||[]).flatMap(h=>h.backends).filter(b=>b.status==='DOWN').length;return {message:`Load balancer ${name} is serving revision ${ticket.newRevision.slice(0,12)}.${down?` ${down} backend(s) report DOWN; check them.`:''}`};}
        if(status.state==='failed')fail('Provisioning reported an error (cloud-init). Open the load balancer console to inspect it.',409);
        if(clock()>=deadline)fail(action==='create'?'The load balancer is still provisioning. Check its status; nothing was retried.':'The new revision is not live yet. Check the load balancer status before retrying.',409);
        await pause(loadBalancerPollMs);
      }
    }));
  }));
  // Network forwards: one reviewed rule at a time, rechecked against the reviewed listen address.
  const forwardReviews=new Map(),readForwards=async(session,serverId,network)=>forwardsView(await reviewedRequest(session,`${networkPath(serverId,network)}/forwards`));
  router.get('/servers/:serverId/networks/:name/forwards',wrap(async(req,res)=>{if(!segment(req.params.name))fail('Invalid network name');res.set('Cache-Control','no-store').json(await readForwards(req.dashboard,req.params.serverId,req.params.name));}));
  router.post('/servers/:serverId/networks/:name/forwards/preview',wrap(async(req,res)=>{
    const {serverId,name}=req.params,action=req.body?.action;if(!segment(name))fail('Invalid network name');if(!['add','remove'].includes(action))fail('Choose add or remove');
    for(const[id,r]of forwardReviews)if(r.expires<=clock())forwardReviews.delete(id);
    if(forwardReviews.size>=100||[...forwardReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending forward reviews; wait for an earlier review to expire',429);
    const rule=ruleFromInput(req.body?.rule,{action}),registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const [forwards,inv,instances]=await Promise.all([readForwards(req.dashboard,serverId,name),infrastructureInventory(req.dashboard.control,serverId,clock),req.dashboard.control.request(`${path(serverId)}/instances`).catch(()=>[])]);
    if(inv.clusterStatus!=='connected')fail('Cluster state is unavailable; try again',503);
    const preview=forwardPreview({action,rule,forwards,instances:Array.isArray(instances)?instances:[],clusterEnabled:inv.clusterEnabled,members:(inv.members||[]).filter(m=>m.status==='Online')});
    const reviewId=randomUUID(),expires=clock()+300000;
    forwardReviews.set(reviewId,{session:req.dashboard,serverId,network:name,preview,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    const {state,...view}=preview;res.json({...view,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/networks/:name/forwards',wrap(async(req,res)=>{
    const {serverId,name}=req.params,ticket=forwardReviews.get(req.body?.reviewId);
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.network!==name)fail('Forward review expired or does not match this session; review again',409);
    const {preview}=ticket,{rule,action}=preview;if(req.body.confirm!==preview.confirm)fail(`Type ${preview.confirm} to confirm`);
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('This review has already been submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:`${action}-forward`,serverId,instanceName:`network:${name}`,resourceKey:`forward:${name}`,body:{action,rule},intent:{network:name,rule:preview.confirm}},async session=>{
      if(ticket.expires<=clock())fail('Forward review expired before execution; review again',409);
      const before=await readForwards(session,serverId,name),find=list=>list.find(f=>f.listenAddress===rule.listenAddress&&(f.location||null)===(rule.target||null))||null;
      if(JSON.stringify(find(before))!==preview.state)fail('Forwards on this listen address changed since review; review again',409);
      const base=`${networkPath(serverId,name)}/forwards`,query=rule.target?`?target=${enc(rule.target)}`:'';
      if(action==='add')await reviewedRequest(session,base,{method:'POST',body:JSON.stringify({listenAddress:rule.listenAddress,protocol:rule.protocol,listenPort:rule.listenPort,targetAddress:rule.targetAddress,targetPort:rule.targetPort,description:rule.description,...(rule.target?{target:rule.target}:{})}),timeoutMs:90000});
      else await reviewedRequest(session,`${base}/${enc(rule.listenAddress)}/${rule.protocol}/${rule.listenPort}${query}`,{method:'DELETE',timeoutMs:90000});
      const present=!!find(await readForwards(session,serverId,name))?.ports.some(p=>p.protocol===rule.protocol&&p.listenPort===rule.listenPort);
      if(present!==(action==='add'))fail(action==='add'?'The rule was not found after creation; inspect the network forwards.':'The rule is still present; inspect the network forwards.',409);
      return {message:action==='add'?`Forward ${preview.confirm} → ${rule.targetAddress}:${rule.targetPort} added. Check that the target answers from a client.`:`Forward ${preview.confirm} removed${preview.effect==='delete-forward'?' and the empty forward deleted':''}.`};
    }));
  }));
  router.post('/servers/:serverId/networks/preview',wrap(async(req,res)=>{
    for(const[id,r]of networkReviews)if(r.expires<=clock())networkReviews.delete(id);
    if(networkReviews.size>=100||[...networkReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending network reviews; wait for an earlier review to expire',429);
    const serverId=req.params.serverId,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const inv=await infrastructureInventory(req.dashboard.control,serverId,clock);
    if(inv.clusterStatus!=='connected')fail('Cluster state is unavailable; try again',503);
    if(inv.clusterEnabled)fail('Clustered networks are changed in Control',409);
    const intent=req.body||{};if(!segment(intent.name))fail('Invalid network name');
    const {spec,state}=changeSpec(intent,await reviewedRequest(req.dashboard,networkPath(serverId,intent.name))),reviewId=randomUUID(),expires=clock()+300000;
    networkReviews.set(reviewId,{session:req.dashboard,serverId,spec,state,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    res.json({spec,state,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.post('/servers/:serverId/networks',wrap(async(req,res)=>{
    const ticket=networkReviews.get(req.body?.reviewId),serverId=req.params.serverId;
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard||ticket.serverId!==serverId)fail('Network review expired or does not match this session; review again',409);
    const {spec}=ticket;if(req.body.confirmName!==spec.name)fail('Confirm the exact network name');
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('This review has already been submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:`${spec.action}-network`,serverId,instanceName:`network:${spec.name}`,resourceKey:`network:${spec.name}`,body:spec,intent:{name:spec.name}},async session=>{
      if(ticket.expires<=clock())fail('Network review expired before execution; review again',409);
      const raw=await reviewedRequest(session,networkPath(serverId,spec.name));
      if(JSON.stringify(networkState(raw))!==JSON.stringify(ticket.state))fail('The network changed since review; review again',409);
      if(spec.action==='delete'){
        await reviewedRequest(session,networkPath(serverId,spec.name),{method:'DELETE',timeoutMs:90000});
        return {message:'Managed bridge deleted. Verify nothing outside Incus depended on it.'};
      }
      const values={};
      if(spec.nat!==ticket.state.nat)values['ipv4.nat']=spec.nat;
      if(spec.mtu!==ticket.state.mtu&&spec.mtu)values['bridge.mtu']=Number(spec.mtu);
      // Control's update blanks the description if it is not passed explicitly.
      await reviewedRequest(session,networkPath(serverId,spec.name),{method:'PUT',body:JSON.stringify({type:'bridge',description:spec.description,values}),timeoutMs:90000});
      return {message:'Managed bridge updated. Running guests keep their current settings until they renew leases or restart.'};
    }));
  }));
  router.get('/alert-config',wrap(async(req,res)=>res.json(alertView(await req.dashboard.control.request('/api/alert-config')))));
  router.put('/alert-config',wrap(async(req,res)=>{
    const current=await req.dashboard.control.request('/api/alert-config'),patch=alertPatch(req.body,alertView(current).rules&&current.config.rules);
    await reviewedRequest(req.dashboard,'/api/alert-config',{method:'PUT',body:JSON.stringify(patch)});
    res.json(alertView(await req.dashboard.control.request('/api/alert-config')));
  }));
  router.post('/alert-config/digest/send-now',wrap(async(req,res)=>{
    await reviewedRequest(req.dashboard,'/api/alert-config/digest/send-now',{method:'POST',body:'{}',timeoutMs:60000});
    res.json(alertView(await req.dashboard.control.request('/api/alert-config')));
  }));
  router.put('/alert-config/webhook',wrap(async(req,res)=>{
    const current=(await req.dashboard.control.request('/api/alert-config')).config?.webhook||null,c=webhookChange(req.body,current);
    if(c.dropOldSecret)await reviewedRequest(req.dashboard,'/api/alert-config',{method:'PUT',body:JSON.stringify({webhook:null})});
    await reviewedRequest(req.dashboard,'/api/alert-config',{method:'PUT',body:JSON.stringify({webhook:c.put})});
    res.json({...alertView(await req.dashboard.control.request('/api/alert-config')),warnings:[...(c.cleartext?['This webhook uses plain HTTP; alert text and any auth value cross the network unencrypted.']:[]),...(c.dropOldSecret?['The stored auth value was removed because the destination changed.']:[])]});
  }));
  router.delete('/alert-config/webhook',wrap(async(req,res)=>{
    const current=(await req.dashboard.control.request('/api/alert-config')).config?.webhook;
    if(!current)fail('No webhook is configured',404);
    if(req.body?.confirmHost!==webhookHost(current.url))fail('Type the exact webhook host to confirm');
    await reviewedRequest(req.dashboard,'/api/alert-config',{method:'PUT',body:JSON.stringify({webhook:null})});
    res.json(alertView(await req.dashboard.control.request('/api/alert-config')));
  }));
  router.post('/alert-config/webhook/test',wrap(async(req,res)=>{
    try{await req.dashboard.control.request('/api/alert-config/test',{method:'POST',body:'{}',timeoutMs:15000});}
    catch(e){fail(`Webhook test failed: ${typeof e.upstreamMessage==='string'&&e.upstreamMessage.length<=200?e.upstreamMessage:'the destination did not accept the message'}`,502);}
    res.json({ok:true});
  }));
  // Acknowledging clears the alert in Control; Control raises it again on its next check if the condition persists.
  router.post('/alerts/ack',wrap(async(req,res)=>{
    const key=req.body?.key;if(typeof key!=='string'||!key||key.length>300||/[\x00-\x1f\x7f]/.test(key))fail('Invalid alert');
    try{await req.dashboard.control.request(`/api/alerts/${enc(key)}/ack`,{method:'POST',body:'{}'});}catch(e){if(e.status===404)fail('That alert is no longer active',404);throw e;}
    req.dashboard.cache=null;res.json({ok:true});
  }));
  router.post('/updates/rescan',wrap(async(req,res)=>{const r=await req.dashboard.control.request('/api/updates/rescan',{method:'POST',body:'{}',timeoutMs:180000});req.dashboard.cache=null;res.json(updatesView(r));}));
  // Runs a package-manager query inside the guest (read-only); the browser asks for confirmation first.
  router.post('/servers/:serverId/instances/:name/check-updates',wrap(async(req,res)=>{const r=await reviewedRequest(req.dashboard,`${path(req.params.serverId,req.params.name)}/check-updates`,{method:'POST',body:'{}',timeoutMs:120000});req.dashboard.cache=null;res.json(guestEntry(r));}));
  const controlUsers=async session=>{const r=await session.control.request('/api/users');if(!Array.isArray(r)||r.length>1000)fail('Control user list unavailable',503);return r;};
  router.get('/users',wrap(async(req,res)=>res.json((await controlUsers(req.dashboard)).map(userView))));
  router.post('/users',wrap(async(req,res)=>{const u=newUser(req.body);res.status(201).json(userView(await reviewedRequest(req.dashboard,'/api/users',{method:'POST',body:JSON.stringify(u)})));}));
  router.put('/users/:id',wrap(async(req,res)=>{
    if(!validUserId(req.params.id))fail('Invalid user id');
    const target=(await controlUsers(req.dashboard)).find(u=>String(u.id)===req.params.id);if(!target)fail('User not found',404);
    const patch=userChange(req.body,userView(target),req.dashboard.user.username);
    res.json(userView(await reviewedRequest(req.dashboard,`/api/users/${enc(req.params.id)}`,{method:'PUT',body:JSON.stringify(patch)})));
  }));
  // Reset another user's two-factor sign-in (lost phone and recovery codes). The username is typed to confirm.
  router.delete('/users/:id/2fa',wrap(async(req,res)=>{
    if(!validUserId(req.params.id))fail('Invalid user id');
    const target=(await controlUsers(req.dashboard)).find(u=>String(u.id)===req.params.id);if(!target)fail('User not found',404);
    if(target.username===req.dashboard.user.username)fail('Turn off your own two-factor sign-in from Two-factor sign-in in your account menu');
    if(req.body?.confirmName!==target.username)fail('Type the exact username to confirm');
    try{res.json(userView(await reviewedRequest(req.dashboard,`/api/users/${enc(req.params.id)}/2fa`,{method:'DELETE'})));}
    catch(e){if(e.status===404)fail('Update Incus Control to 0.2.0-alpha.67 or later for two-factor sign-in.',409);throw e;}
  }));
  router.delete('/users/:id',wrap(async(req,res)=>{
    if(!validUserId(req.params.id))fail('Invalid user id');
    const target=(await controlUsers(req.dashboard)).find(u=>String(u.id)===req.params.id);if(!target)fail('User not found',404);
    if(target.username===req.dashboard.user.username)fail('You cannot delete your own account');
    if(req.body?.confirmName!==target.username)fail('Type the exact username to confirm');
    await reviewedRequest(req.dashboard,`/api/users/${enc(req.params.id)}`,{method:'DELETE'});res.json({ok:true});
  }));
  const rawProfilePath=(server,name)=>`${path(server)}/profiles/${enc(name)}`;
  router.get('/servers/:serverId/profile-settings/:name',wrap(async(req,res)=>res.json(editableView(await reviewedRequest(req.dashboard,rawProfilePath(req.params.serverId,req.params.name))))));
  router.post('/servers/:serverId/profile-settings/:name/preview',wrap(async(req,res)=>{
    for(const[id,r]of settingsReviews)if(r.expires<=clock())settingsReviews.delete(id);
    if(settingsReviews.size>=100||[...settingsReviews.values()].filter(r=>r.session===req.dashboard).length>=10)fail('Too many pending profile reviews; wait for an earlier review to expire',429);
    const {serverId,name}=req.params,registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target)fail('Connection not found',404);
    const raw=await reviewedRequest(req.dashboard,rawProfilePath(serverId,name));if(raw?.name!==name)fail('Profile unavailable',503);
    const {spec,usedByCount}=profileChange(req.body,raw),reviewId=randomUUID(),expires=clock()+300000;
    settingsReviews.set(reviewId,{session:req.dashboard,serverId,name,spec,state:snapshot(raw),expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
    res.json({spec,usedByCount,reviewId,expiresAt:new Date(expires).toISOString()});
  }));
  router.put('/servers/:serverId/profile-settings/:name',wrap(async(req,res)=>{
    const ticket=settingsReviews.get(req.body?.reviewId),{serverId,name}=req.params;
    if(!ticket||ticket.expires<=clock()||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name)fail('Profile review expired or does not match this session; review again',409);
    if(req.body.confirmName!==name)fail('Confirm the exact profile name');
    if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('This review has already been submitted',409);
    const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
    ticket.requestId=req.body.requestId;
    res.status(202).json(await enqueue(req,{kind:'profile-settings',serverId,instanceName:`profile:${name}`,resourceKey:`profile:${name}`,body:ticket.spec},async session=>{
      if(ticket.expires<=clock())fail('Profile review expired before execution; review again',409);
      const raw=await reviewedRequest(session,rawProfilePath(serverId,name));
      if(snapshot(raw)!==ticket.state)fail('The profile or its references changed since review; review again',409);
      await reviewedRequest(session,rawProfilePath(serverId,name),{method:'PUT',body:JSON.stringify(controlBody(raw,ticket.spec)),timeoutMs:90000});
      return {message:'Profile devices and settings updated. Instances using it pick up device changes on their next start or hot-plug; guest behavior is not verified.'};
    }));
  }));
  router.get('/servers/:serverId/networks/:name/address-inventory',wrap(async(req,res)=>{
    if(!segment(req.params.name))fail('Invalid network name');res.json(await reviewedRequest(req.dashboard,`${path(req.params.serverId)}/networks/${enc(req.params.name)}/address-inventory`,{timeoutMs:90000}));
  }));
  router.get('/servers/:serverId/resource-inventory',wrap(async(req,res)=>res.json(await infrastructureInventory(req.dashboard.control,req.params.serverId,clock))));
  router.get('/servers/:serverId/resource-inventory/:kind/:name',wrap(async(req,res)=>{
    const {serverId,kind,name}=req.params;
    if(!['profiles','networks','storage-pools'].includes(kind))fail('Unknown resource type',404);
    const raw=await req.dashboard.control.request(`${path(serverId)}/${kind}/${enc(name)}`,{timeoutMs:30000});
    if(raw?.name!==name)fail('Resource identity changed; refresh the inventory',409);
    res.json(resourceDetail(kind,raw));
  }));
  router.get('/servers/:serverId/create-options',wrap(async(req,res)=>res.json(await instanceChoices(req.dashboard.control,req.params.serverId))));
  router.get('/servers/:serverId/:collection',wrap(async(req,res)=>{if(!['profiles','networks','storage-pools','cluster'].includes(req.params.collection))fail('Unknown collection',404);res.json(await req.dashboard.control.request(`${path(req.params.serverId)}/${req.params.collection}`));}));
  router.post('/servers/:serverId/instances/preview',wrap(async(req,res)=>res.json({spec:validateInstanceCreate(req.body,await instanceChoices(req.dashboard.control,req.params.serverId))})));
  router.post('/servers/:serverId/instances',wrap(async(req,res)=>{
    const {serverId}=req.params,spec=validateInstanceCreate(req.body,await instanceChoices(req.dashboard.control,serverId));
    if(req.body.confirmName!==spec.name)fail('Confirm the exact instance name before creating');
    res.status(202).json(await enqueue(req,{kind:'create-instance',serverId,instanceName:spec.name,body:spec},async s=>{
      const list=await s.control.request(`${path(serverId)}/instances`);if(list.some(i=>i.name===spec.name))fail('Instance name already exists',409);
      // Recheck live choices after queueing; a removed profile or image cannot silently fall back.
      validateInstanceCreate(req.body,await instanceChoices(s.control,serverId));
      await reviewedRequest(s,`${path(serverId)}/instances`,{method:'POST',body:JSON.stringify(spec),timeoutMs:300000});
      const live=await s.control.request(path(serverId,spec.name));
      if(live.name!==spec.name||live.type!==spec.type)fail('Creation returned unexpected instance details. Inspect the target.',409);
      return {message:`${spec.type==='virtual-machine'?'Virtual machine':'Container'} created${spec.start?'; start requested':''}. Guest boot and cloud-init completion are separate.`};
    }));
  }));
  router.get('/servers/:serverId/instances/:name/resource-readings',wrap(async(req,res)=>{res.set('Cache-Control','no-store');res.json(await reviewedRequest(req.dashboard,`${path(req.params.serverId,req.params.name)}/resource-readings`,{timeoutMs:130000}));}));
  const bootSources=new Map([['console','Console output'],['lxc.log','Container startup'],['qemu.early.log','Early QEMU startup'],['qemu.log','QEMU hardware']]);
  async function availableBootLogs(req){const raw=await req.dashboard.control.request(`${path(req.params.serverId,req.params.name)}/logs`);if(!Array.isArray(raw?.tabs))fail('Boot log inventory is unavailable',502);const seen=new Set();return raw.tabs.filter(t=>bootSources.has(t?.source)&&!seen.has(t.source)&&seen.add(t.source)).map(t=>({source:t.source,label:bootSources.get(t.source)}));}
  router.get('/servers/:serverId/instances/:name/boot-log/sources',wrap(async(req,res)=>{res.set('Cache-Control','no-store');res.json({sources:await availableBootLogs(req)});}));
  router.get('/servers/:serverId/instances/:name/boot-log',wrap(async(req,res)=>{
    const source=req.query.source??'console';if(typeof source!=='string'||!bootSources.has(source))fail('Unsupported boot log source');
    if(source!=='console'&&!(await availableBootLogs(req)).some(t=>t.source===source))fail('This boot log is no longer available. Refresh the source list.',404);
    const raw=await req.dashboard.control.request(`${path(req.params.serverId,req.params.name)}/logs/${enc(source)}`);if(typeof raw?.content!=='string')fail('Boot log output is unavailable',502);
    const limit=65536,content=raw.content.slice(-limit).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'');
    res.set('Cache-Control','no-store');res.json({source,content,truncated:raw.content.length>limit,limit,checkedAt:new Date(clock()).toISOString()});
  }));
  router.get('/servers/:serverId/instances/:name',wrap(async(req,res)=>{const i=await req.dashboard.control.request(path(req.params.serverId,req.params.name));res.json({name:i.name,type:i.type,status:i.status,description:i.description,location:i.location,profiles:i.profiles,createdAt:i.created_at,uuid:i.config?.['volatile.uuid']||null,architecture:i.architecture,limits:{cpu:i.config?.['limits.cpu']||'',memory:i.config?.['limits.memory']||'',effectiveCpu:i.expanded_config?.['limits.cpu']||'',effectiveMemory:i.expanded_config?.['limits.memory']||''},devices:Object.entries(i.expanded_devices||i.devices||{}).map(([name,d])=>({name,type:d.type,network:d.network,pool:d.pool,size:d.size,path:d.path,listen:d.type==='proxy'?d.listen:undefined,connect:d.type==='proxy'?d.connect:undefined,fixedMac:d.type==='nic'&&d.hwaddr?true:undefined}))});}));
  router.delete('/servers/:serverId/instances/:name',wrap(async(req,res)=>{
    const {serverId,name}=req.params,{confirmName,expectedUuid}=req.body||{};
    if(confirmName!==name)fail('Confirm the exact instance name');
    if(typeof expectedUuid!=='string'||!expectedUuid||expectedUuid.length>128)fail('A verified instance UUID is required');
    res.status(202).json(await enqueue(req,{kind:'delete-instance',serverId,instanceName:name,body:{expectedUuid},intent:{expectedUuid}},async s=>{
      const live=await s.control.request(path(serverId,name));if(live.config?.['volatile.uuid']!==expectedUuid)fail('Instance identity changed. Refresh and inspect it before deletion.',409);
      await s.control.request(path(serverId,name),{method:'DELETE',timeoutMs:300000});
      const list=await s.control.request(`${path(serverId)}/instances`);if(list.some(i=>i.name===name))fail('Deletion could not be confirmed. Inspect the target before retrying.',409);
      for(const r of await deployments.list())if(r.serverId===serverId&&r.instanceName===name&&r.instanceUuid===expectedUuid)await deployments.update(r.id,{status:'deleted',instanceStatus:'Deleted',serviceStatus:'unverified',appUrl:null});
      return {message:'Instance deletion confirmed. Operation history retained.'};
    }));
  }));
  router.post('/servers/:serverId/instances/:name/rename',wrap(async(req,res)=>{
    const {serverId,name}=req.params,{confirmName,newName,expectedUuid}=req.body||{},release=req.body?.releaseMac===true?{releaseMac:true}:{};
    if(confirmName!==name)fail('Confirm the exact instance name');
    if(typeof newName!=='string'||!/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(newName)||newName===name)fail('Enter a different valid instance name');
    if(typeof expectedUuid!=='string'||!expectedUuid||expectedUuid.length>128)fail('A verified instance UUID is required');
    res.status(202).json(await enqueue(req,{kind:'rename-instance',serverId,instanceName:name,body:{newName,expectedUuid,...release},intent:{newName,expectedUuid}},async s=>{
      const live=await s.control.request(path(serverId,name));
      if(live.config?.['volatile.uuid']!==expectedUuid)fail('Instance identity changed. Refresh and inspect it before renaming.',409);
      if(live.status!=='Stopped')fail('Stop the instance before renaming it.',409);
      await reviewedRequest(s,`${path(serverId,name)}/rename`,{method:'POST',body:JSON.stringify({newName,expectedUuid,...release}),timeoutMs:120000});
      const list=await s.control.request(`${path(serverId)}/instances`);if(!list.some(i=>i.name===newName)||list.some(i=>i.name===name))fail('Rename could not be confirmed. Inspect the target before retrying.',409);
      return {message:`Renamed to ${newName}. The instance stays stopped and nothing was deleted.`};
    }));
  }));
  router.post('/servers/:serverId/instances/:name/action',wrap(async(req,res)=>{const {serverId,name}=req.params,{action}=req.body||{};if(!['start','stop','restart'].includes(action))fail('Unsupported power action');if(req.body.confirmName!==name)fail('Confirm the exact instance name');res.status(202).json(await enqueue(req,{kind:action,serverId,instanceName:name,body:{action},intent:{action}},async s=>{await reviewedRequest(s,`${path(serverId,name)}/action`,{method:'POST',body:JSON.stringify({action,force:false,timeout:60}),timeoutMs:90000});for(const r of await deployments.list())if(r.serverId===serverId&&r.instanceName===name&&['created','deployed'].includes(r.status))await deployments.update(r.id,{serviceStatus:action==='stop'?'not-running':'unverified',verification:null,appUrl:null});return {message:'Power action completed'};}));}));
  router.post('/servers/:serverId/instances/:name/guest-network',wrap(async(req,res)=>res.json(await reviewedRequest(req.dashboard,`${path(req.params.serverId,req.params.name)}/guest-network`,{method:'POST',body:'{}',timeoutMs:240000}))));
  router.post('/servers/:serverId/instances/:name/guest-storage',wrap(async(req,res)=>res.json(await reviewedRequest(req.dashboard,`${path(req.params.serverId,req.params.name)}/guest-storage`,{method:'POST',body:'{}',timeoutMs:120000}))));
  router.get('/servers/:serverId/instances/:name/guest-shutdown/options',wrap(async(req,res)=>res.json(await reviewedRequest(req.dashboard,`${path(req.params.serverId,req.params.name)}/guest-shutdown/options`,{timeoutMs:50000}))));
  router.post('/servers/:serverId/instances/:name/guest-shutdown',wrap(async(req,res)=>{
    const {serverId,name}=req.params,{expectedUuid,confirmName}=req.body||{};
    if(confirmName!==name||typeof expectedUuid!=='string'||!expectedUuid||expectedUuid.length>128)fail('Confirm the VM name and reviewed identity');
    res.status(202).json(await enqueue(req,{kind:'guest-shutdown',serverId,instanceName:name,body:{expectedUuid}},async s=>{
      await reviewedRequest(s,`${path(serverId,name)}/guest-shutdown`,{method:'POST',body:JSON.stringify({expectedUuid,confirmName:name}),timeoutMs:120000});
      return {message:'Guest-initiated shutdown confirmed: VM is Stopped. No force-stop was used.'};
    }));
  }));
  router.put('/servers/:serverId/instances/:name/resources',wrap(async(req,res)=>{
    const {serverId,name}=req.params,{cpu,memory,description}=req.body||{};
    if(typeof cpu!=='string'||!(cpu===''||/^(?:[1-9]\d{0,2}|\d+(?:[-,]\d+)+)$/.test(cpu)))fail('Use a CPU count or CPU set');
    if(typeof memory!=='string'||!(memory===''||/^[1-9]\d*(?:MiB|GiB|TiB|%)$/.test(memory)))fail('Use a memory size such as 2GiB');
    if(typeof description!=='string'||description.length>255)fail('Description must be at most 255 characters');
    const resources={cpu,memory,description};
    res.status(202).json(await enqueue(req,{kind:'resources',serverId,instanceName:name,body:resources},async s=>{
      const i=await s.control.request(path(serverId,name)),config={};for(const[k,v]of Object.entries(i.config||{}))if(!k.startsWith('volatile.')&&!k.startsWith('image.')&&!['limits.cpu','limits.memory','cloud-init.user-data','cloud-init.vendor-data','cloud-init.network-config'].includes(k))config[k]=v;
      const result=await s.control.request(`${path(serverId,name)}/config`,{method:'PUT',body:JSON.stringify({...resources,config,cloudInitUserData:i.config?.['cloud-init.user-data']||'',cloudInitVendorData:i.config?.['cloud-init.vendor-data']||'',cloudInitNetworkConfig:i.config?.['cloud-init.network-config']||''}),timeoutMs:90000});
      return {message:result.restartRequired?'Resources saved. Restart this VM when convenient to apply the change.':'Resources saved'};
    }));
  }));
  router.get('/servers/:serverId/instances/:name/backup-destinations',wrap(async(req,res)=>{res.json(await req.dashboard.control.request(`${path(req.params.serverId,req.params.name)}/anvilonix-backup`));}));
  router.post('/servers/:serverId/instances/:name/backup',wrap(async(req,res)=>{const {serverId,name}=req.params,destination=req.body?.destination;if(!destination||!['policy','local','target'].includes(destination.mode)||(destination.mode==='target'&&(!segment(destination.targetId))))fail('Choose a valid backup destination');if(req.body.confirmName!==name)fail('Confirm the exact instance name');res.status(202).json(await enqueue(req,{kind:'backup-request',serverId,instanceName:name,body:{destination}},async s=>{await s.control.request(`${path(serverId,name)}/anvilonix-backup`,{method:'POST',body:JSON.stringify({destination}),timeoutMs:45000});return {message:'Backup request accepted by the protection engine. Check backup status for its final result.'};}));}));
  // A template built from a published image can only deploy where that image lives.
  function localImageServer(t,serverId){if(t.spec?.imageSource==='local'&&serverId!==undefined&&t.origin?.serverId!==serverId)fail(`This template uses the image ${t.spec.image}, which exists only on the connection it was published on. Deploy it there.`,409);}
  router.post('/deploy/preview',wrap(async(req,res)=>{const t=await findTemplate(req.body?.templateId);if(!t)fail('Template not found',404);localImageServer(t,req.body?.serverId);const spec=buildDeploySpec(t,req.body.instanceName,req.body.overrides,req.body.parameters);res.json({spec,notes:t.notes||''});}));

// Cluster member evacuate/restore (Tier 2: host maintenance)
const memberReview=new Map();
router.get('/servers/:serverId/cluster/members/:member/evacuate/preview',wrap(async(req,res)=>{
  const {serverId,member}=req.params;
  for(const[id,r]of memberReview)if(r.expires<=clock())memberReview.delete(id);
  if(memberReview.size>=50||[...memberReview.values()].filter(r=>r.session===req.dashboard).length>=5)fail('Too many pending member reviews; wait for an earlier review to expire',429);
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target)fail('Connection not found',404);
  const cluster=await reviewedRequest(req.dashboard,`${path(serverId)}/cluster`,{timeoutMs:30000});
  const targetMember=cluster.members?.find(m=>m.name===member);
  if(!targetMember)fail('Member not found',404);
  if(targetMember.status!=='Online')fail('Member must be online to evacuate',409);
  const instances=await req.dashboard.control.request(`${path(serverId)}/instances`);
  const memberInstances=instances.filter(i=>i.location===member);
  const preview={member,status:targetMember.status,roles:targetMember.roles,instances:memberInstances.map(i=>({name:i.name,type:i.type,status:i.status}))};
  const reviewId=randomUUID(),expires=clock()+300000;
  memberReview.set(reviewId,{session:req.dashboard,serverId,member,action:'evacuate',preview,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
  res.json({...preview,reviewId,expiresAt:new Date(expires).toISOString()});
}));
router.post('/servers/:serverId/cluster/members/:member/evacuate',wrap(async(req,res)=>{
  const {serverId,member}=req.params,ticket=memberReview.get(req.body?.reviewId);
  if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.member!==member||ticket.action!=='evacuate'||ticket.expires<=clock())fail('Member evacuate review expired or does not match; review again',409);
  if(req.body.confirmName!==member)fail('Confirm the exact member name to evacuate');
  if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
  ticket.requestId=req.body.requestId;
  res.status(202).json(await enqueue(req,{kind:'evacuate-member',serverId,resourceKey:'member:'+member,body:{member}},async s=>{
    if(ticket.expires<=clock())fail('Member review expired before execution',409);
    await reviewedRequest(s,`${path(serverId)}/cluster/members/${enc(member)}/evacuate`,{method:'POST',body:'{}',timeoutMs:600000});
    return {message:`Member ${member} evacuated. Instances have been moved or stopped. Check the member state before restoring.`};
  }));
}));
router.get('/servers/:serverId/cluster/members/:member/restore/preview',wrap(async(req,res)=>{
  const {serverId,member}=req.params;
  for(const[id,r]of memberReview)if(r.expires<=clock())memberReview.delete(id);
  if(memberReview.size>=50||[...memberReview.values()].filter(r=>r.session===req.dashboard).length>=5)fail('Too many pending member reviews; wait for an earlier review to expire',429);
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target)fail('Connection not found',404);
  const cluster=await reviewedRequest(req.dashboard,`${path(serverId)}/cluster`,{timeoutMs:30000});
  const targetMember=cluster.members?.find(m=>m.name===member);
  if(!targetMember)fail('Member not found',404);
  const preview={member,status:targetMember.status,roles:targetMember.roles};
  const reviewId=randomUUID(),expires=clock()+300000;
  memberReview.set(reviewId,{session:req.dashboard,serverId,member,action:'restore',preview,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
  res.json({...preview,reviewId,expiresAt:new Date(expires).toISOString()});
}));
router.post('/servers/:serverId/cluster/members/:member/restore',wrap(async(req,res)=>{
  const {serverId,member}=req.params,ticket=memberReview.get(req.body?.reviewId);
  if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.member!==member||ticket.action!=='restore'||ticket.expires<=clock())fail('Member restore review expired or does not match; review again',409);
  if(req.body.confirmName!==member)fail('Confirm the exact member name to restore');
  if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
  ticket.requestId=req.body.requestId;
  res.status(202).json(await enqueue(req,{kind:'restore-member',serverId,resourceKey:'member:'+member,body:{member}},async s=>{
    if(ticket.expires<=clock())fail('Member review expired before execution',409);
    await reviewedRequest(s,`${path(serverId)}/cluster/members/${enc(member)}/restore`,{method:'POST',body:'{}',timeoutMs:600000});
    return {message:`Member ${member} restored. Instances may be moved back to this member.`};
  }));
}));

// Proxy ports (Tier 3: day-two instance operations)
const portReviews=new Map();
function portsPath(serverId,name){return `${path(serverId)}/instances/${enc(name)}/ports`;}
router.get('/servers/:serverId/instances/:name/ports',wrap(async(req,res)=>{
  const {serverId,name}=req.params;
  const instance=await reviewedRequest(req.dashboard,path(serverId,name),{timeoutMs:30000});
  if(!instance)fail('Instance not found',404);
  const devices=instance.expanded_devices||instance.devices||{};
  const ports=[];
  for(const[key,dev]of Object.entries(devices)){
    if(dev.type!=='proxy'||!dev.listen||!dev.connect)continue;
    const parts=dev.listen.split(':'),proto=parts[0],hostPort=parts[parts.length-1];
    const connectParts=dev.connect.split(':'),containerPort=connectParts[connectParts.length-1];
    ports.push({key,host:hostPort,container:containerPort,protocol:proto});
  }
  ports.sort((a,b)=>Number(a.host)-Number(b.host));
  res.json(ports);
}));
router.post('/servers/:serverId/instances/:name/ports/preview',wrap(async(req,res)=>{
  const {serverId,name}=req.params;
  for(const[id,r]of portReviews)if(r.expires<=clock())portReviews.delete(id);
  if(portReviews.size>=50||[...portReviews.values()].filter(r=>r.session===req.dashboard).length>=5)fail('Too many pending port reviews; wait for an earlier review to expire',429);
  const {host,container,protocol}=req.body||{};
  if(typeof host!=='number'||host<1||host>65535)fail('Host port is required (1-65535)');
  if(typeof container!=='number'||container<1||container>65535)fail('Container port is required (1-65535)');
  const proto=protocol==='udp'?'udp':'tcp';
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target)fail('Connection not found',404);
  const instance=await reviewedRequest(req.dashboard,path(serverId,name),{timeoutMs:30000});
  if(instance.config?.['volatile.uuid']===undefined)fail('Instance identity unavailable',503);
  const devices=instance.expanded_devices||instance.devices||{};
  const proposedKey=`port-${proto}-${host}`;
  if(proposedKey in devices)fail('Port mapping already exists',409);
  for(const[key,dev]of Object.entries(devices)){
    if(dev.type!=='proxy'||!dev.listen)continue;
    const parts=dev.listen.split(':');
    if(parts[parts.length-1]===String(host)&&parts[0]===proto)fail(`Host port ${proto}/${host} already in use`,409);
  }
  const preview={instanceName:name,instanceUuid:instance.config['volatile.uuid'],currentPorts:Object.entries(devices).filter(([,d])=>d.type==='proxy'&&d.listen).map(([k,d])=>{const p=d.listen.split(':');return{key:k,host:p[p.length-1],container:d.connect.split(':')[d.connect.split(':').length-1],protocol:p[0]}}),proposed:{key:proposedKey,host,container,protocol:proto},warnings:proto==='udp'?['UDP proxy devices are stateless; ensure the application handles packet loss']:[]};
  const reviewId=randomUUID(),expires=clock()+300000;
  portReviews.set(reviewId,{session:req.dashboard,serverId,name,action:'add',preview,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
  res.json({...preview,reviewId,expiresAt:new Date(expires).toISOString()});
}));
router.post('/servers/:serverId/instances/:name/ports',wrap(async(req,res)=>{
  const {serverId,name}=req.params,ticket=portReviews.get(req.body?.reviewId);
  if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.action!=='add'||ticket.expires<=clock())fail('Port review expired or does not match; review again',409);
  if(req.body.confirmName!==name)fail('Confirm the exact instance name');
  if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
  ticket.requestId=req.body.requestId;
  const {proposed}=ticket.preview;
  res.status(202).json(await enqueue(req,{kind:'add-proxy-port',serverId,instanceName:name,body:{host:proposed.host,container:proposed.container,protocol:proposed.protocol}},async s=>{
    if(ticket.expires<=clock())fail('Port review expired before execution',409);
    await reviewedRequest(s,portsPath(serverId,name),{method:'POST',body:JSON.stringify({host:proposed.host,container:proposed.container,protocol:proposed.protocol}),timeoutMs:90000});
    return {message:`Proxy port ${proposed.protocol}/${proposed.host}→${proposed.container} added to ${name}.`};
  }));
}));
router.post('/servers/:serverId/instances/:name/ports/:key/preview',wrap(async(req,res)=>{
  const {serverId,name,key}=req.params;
  for(const[id,r]of portReviews)if(r.expires<=clock())portReviews.delete(id);
  if(portReviews.size>=50||[...portReviews.values()].filter(r=>r.session===req.dashboard).length>=5)fail('Too many pending port reviews; wait for an earlier review to expire',429);
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target)fail('Connection not found',404);
  const instance=await reviewedRequest(req.dashboard,path(serverId,name),{timeoutMs:30000});
  if(instance.config?.['volatile.uuid']===undefined)fail('Instance identity unavailable',503);
  const devices=instance.expanded_devices||instance.devices||{};
  const dev=devices[key];
  if(!dev||dev.type!=='proxy')fail('Proxy port not found',404);
  const parts=dev.listen.split(':'),proto=parts[0],hostPort=parts[parts.length-1];
  const connectParts=dev.connect.split(':'),containerPort=connectParts[connectParts.length-1];
  const preview={instanceName:name,instanceUuid:instance.config['volatile.uuid'],port:{key,host:hostPort,container:containerPort,protocol:proto}};
  const reviewId=randomUUID(),expires=clock()+300000;
  portReviews.set(reviewId,{session:req.dashboard,serverId,name,action:'remove',key,preview,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
  res.json({...preview,reviewId,expiresAt:new Date(expires).toISOString()});
}));
router.post('/servers/:serverId/instances/:name/ports/:key',wrap(async(req,res)=>{
  const {serverId,name,key}=req.params,ticket=portReviews.get(req.body?.reviewId);
  if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.action!=='remove'||ticket.key!==key||ticket.expires<=clock())fail('Port review expired or does not match; review again',409);
  if(req.body.confirmName!==name)fail('Confirm the exact instance name');
  if(req.body.confirmKey!==key)fail('Confirm the exact port mapping to remove');
  if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
  ticket.requestId=req.body.requestId;
  res.status(202).json(await enqueue(req,{kind:'remove-proxy-port',serverId,instanceName:name,resourceKey:'port:'+key,body:{key}},async s=>{
    if(ticket.expires<=clock())fail('Port review expired before execution',409);
    const inst=await reviewedRequest(s,path(serverId,name),{timeoutMs:30000});
    const devices=inst.expanded_devices||inst.devices||{};
    if(!devices[key]||devices[key].type!=='proxy')fail('Port mapping already removed',409);
    const newDevices={...devices};
    delete newDevices[key];
    await reviewedRequest(s,path(serverId,name),{method:'PUT',body:JSON.stringify({devices:newDevices,expectedUuid:ticket.preview.instanceUuid}),timeoutMs:90000});
    return {message:`Proxy port ${ticket.preview.port.protocol}/${ticket.preview.port.host}→${ticket.preview.port.container} removed from ${name}.`};
  }));
}));

// Instance move to another member (Tier 2: host maintenance)
const moveReviews=new Map();
router.get('/servers/:serverId/instances/:name/move/preview',wrap(async(req,res)=>{
  const {serverId,name}=req.params;
  for(const[id,r]of moveReviews)if(r.expires<=clock())moveReviews.delete(id);
  if(moveReviews.size>=50||[...moveReviews.values()].filter(r=>r.session===req.dashboard).length>=5)fail('Too many pending move reviews; wait for an earlier review to expire',429);
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target)fail('Connection not found',404);
  const instance=await reviewedRequest(req.dashboard,path(serverId,name),{timeoutMs:30000});
  if(instance.config?.['volatile.uuid']===undefined)fail('Instance identity unavailable',503);
  const cluster=await reviewedRequest(req.dashboard,`${path(serverId)}/cluster`,{timeoutMs:30000});
  const onlineMembers=cluster.members?.filter(m=>m.status==='Online'&&m.name!==instance.location).map(m=>({name:m.name,status:m.status,roles:m.roles}))||[];
  const preview={instanceName:name,currentMember:instance.location,type:instance.type,status:instance.status,uuid:instance.config['volatile.uuid'],targetMembers:onlineMembers};
  if(!onlineMembers.length)fail('No other online members available for move',409);
  const reviewId=randomUUID(),expires=clock()+300000;
  moveReviews.set(reviewId,{session:req.dashboard,serverId,name,preview,expires,connection:{apiUrl:target.apiUrl,fingerprint:target.fingerprint}});
  res.json({...preview,reviewId,expiresAt:new Date(expires).toISOString()});
}));
router.post('/servers/:serverId/instances/:name/move',wrap(async(req,res)=>{
  const {serverId,name}=req.params,ticket=moveReviews.get(req.body?.reviewId);
  if(!ticket||ticket.session!==req.dashboard||ticket.serverId!==serverId||ticket.name!==name||ticket.expires<=clock())fail('Instance move review expired or does not match; review again',409);
  const {targetMember,mode,confirmName,expectedUuid}=req.body||{};
  if(confirmName!==name)fail('Confirm the exact instance name');
  if(typeof expectedUuid!=='string'||!expectedUuid||expectedUuid.length>128)fail('A verified instance UUID is required');
  if(typeof targetMember!=='string'||!targetMember||!ticket.preview.targetMembers.some(m=>m.name===targetMember))fail('Select a valid target member from the review');
  if(!['live','stopped'].includes(mode))fail('Move mode must be live or stopped');
  if(ticket.requestId&&ticket.requestId!==req.body.requestId)fail('Review already submitted',409);
  const registry=await req.dashboard.control.request('/api/servers'),target=registry.find(s=>s.id===serverId);
  if(!target||target.apiUrl!==ticket.connection.apiUrl||target.fingerprint!==ticket.connection.fingerprint)fail('Connection changed; review again',409);
  ticket.requestId=req.body.requestId;
  res.status(202).json(await enqueue(req,{kind:'move-instance',serverId,instanceName:name,body:{targetMember,mode,expectedUuid},intent:{targetMember,mode,expectedUuid}},async s=>{
    if(ticket.expires<=clock())fail('Move review expired before execution',409);
    await reviewedRequest(s,path(serverId,name)+'/move',{method:'POST',body:JSON.stringify({targetMember,mode,expectedUuid,confirmName:name}),timeoutMs:600000});
    return {message:`Instance ${name} moved to ${targetMember} (${mode}). The instance is now on the target member.`};
  }));
}));
  router.post('/deploy',wrap(async(req,res)=>{
    const {serverId,templateId,instanceName,parameters,overrides}=req.body||{};if(!segment(serverId))fail('Select a registered server');
    const t=await findTemplate(templateId);if(!t)fail('Template not found',404);localImageServer(t,serverId);const spec=buildDeploySpec(t,instanceName,overrides,parameters);
    if(req.body.confirmName!==instanceName)fail('Confirm the instance name before deploying');
    const result=await enqueue(req,{kind:'deploy',serverId,instanceName,body:{templateId,spec}},async(s,j)=>{
      const instances=await s.control.request(`${path(serverId)}/instances`);if(instances.some(i=>i.name===instanceName))fail('Instance name already exists',409);
      const record={id:j.id,connection:j.connection,serverId,instanceName,templateId,templateName:t.name,username:s.user.username,controlUrl,deployedAt:new Date(clock()).toISOString(),status:'submitting',serviceStatus:'unverified',readinessCheck:readinessCheck(t,parameters),appAccess:resolveAppAccess(t.access,spec.ports,parameters?.[t.access?.hostnameInput])};
      await deployments.add(record);
      try {await reviewedRequest(s,`${path(serverId)}/instances`,{method:'POST',body:JSON.stringify(spec),timeoutMs:300000});const created=await s.control.request(path(serverId,instanceName));await deployments.update(record.id,{status:'created',instanceUuid:created.config?.['volatile.uuid']||null,instanceCreatedAt:created.created_at||null});}
      catch(e){await deployments.update(record.id,{status:'needs-attention'});throw e;}
      verify({...record,status:'created'},s).catch(()=>{});
      return {message:'Instance created. Installation and application readiness are tracked separately.'};
    });res.status(202).json(result);
  }));
  router.delete('/deployments/:id',wrap(async(req,res)=>{
    await initialized;const r=await deployments.get(req.params.id);if(!r)fail('Native deployment not found',404);
    if(!['created','deployed'].includes(r.status))fail('Only a confirmed native deployment can be deleted. Inspect uncertain work in advanced tools.',409);
    if(req.body?.confirmName!==r.instanceName)fail('Confirm the exact instance name');
    res.status(202).json(await enqueue(req,{kind:'delete-deployment',serverId:r.serverId,instanceName:r.instanceName,body:{id:r.id}},async s=>{
      const current=await deployments.get(r.id);if(!['created','deployed'].includes(current.status))fail('Deployment state changed',409);
      const registry=await s.control.request('/api/servers'),target=registry.find(s=>s.id===r.serverId);if(r.connection&&(!target||target.apiUrl!==r.connection.apiUrl||target.fingerprint!==r.connection.fingerprint))fail('Deployment connection changed',409);
      const live=await s.control.request(path(r.serverId,r.instanceName));if(r.instanceUuid?r.instanceUuid!==live.config?.['volatile.uuid']:!(r.instanceCreatedAt&&r.instanceCreatedAt===live.created_at))fail('Instance identity could not be confirmed. Inspect it in advanced tools before deletion.',409);
      await deployments.update(r.id,{status:'deleting',serviceStatus:'unverified',appUrl:null});
      try{await s.control.request(path(r.serverId,r.instanceName),{method:'DELETE',timeoutMs:300000});const list=await s.control.request(`${path(r.serverId)}/instances`);if(list.some(i=>i.name===r.instanceName))throw new Error('Still listed');await deployments.update(r.id,{status:'deleted',instanceStatus:'Deleted',appUrl:null});}
      catch(e){await deployments.update(r.id,{status:'delete-uncertain',appUrl:null});throw e;}
      return {message:'Instance deletion confirmed. Deployment history retained.'};
    }));
  }));
  router.post('/deployments/:id/verify',wrap(async(req,res)=>{await initialized;const r=await deployments.get(req.params.id);if(!r)fail('Native deployment not found',404);await verify(r,req.dashboard);res.json(publicRecord(await deployments.get(r.id)));}));
  // Resolves needs-attention jobs whose effect is now visible, using the signed-in administrator's
  // session. Never replays anything; "not seen" is only noted on the job.
  async function reconcile(session){
    await initialized;
    const registry=await session.control.request('/api/servers'),found=await reconcileJobs({jobs:await jobs.list(),request:(p,o)=>session.control.request(p,o),registry,now:clock()}),at=new Date(clock()).toISOString();
    for(const {job,effect,note} of found){
      if(effect==='present'){
        const done=await jobs.update(job.id,{status:'succeeded',reconciled:true,reconciledAt:at,message:`Confirmed after restart: ${note}. The original attempt was not replayed.`},{statuses:['needs-attention']});
        if(done&&job.kind==='delete-instance')for(const r of await deployments.list())if(r.serverId===job.serverId&&r.instanceName===job.instanceName&&r.instanceUuid===job.intent.expectedUuid)await deployments.update(r.id,{status:'deleted',instanceStatus:'Deleted',serviceStatus:'unverified',appUrl:null});
      }else{
        const message=`Checked after restart: ${note}. The change may not have been applied; inspect the target before retrying.`;
        if(job.message!==message)await jobs.update(job.id,{observation:'no-effect-seen',reconciledAt:at,message},{statuses:['needs-attention']});
      }
    }
    return found.length;
  }
  return {router,reconcile,
    // A one-line audit record for work another service carries out (for example a host update run).
    async auditEvent(session,{kind,serverId,target,message}){await initialized;if((await jobs.list()).length>=5000)fail('Operation history capacity reached',503);const at=new Date(clock()).toISOString();await jobs.add({id:randomUUID(),kind,serverId,instanceName:target,username:session.user.username,status:'succeeded',deployedAt:at,finishedAt:at,message});},
    async consoleAudit(session,serverId,name,kind="terminal"){await initialized;if((await jobs.list()).length>=5000)fail('Operation history capacity reached',503);const id=randomUUID();await jobs.add({id,kind:kind+'-session',serverId,instanceName:name,username:session.user.username,status:'running',deployedAt:new Date(clock()).toISOString(),message:kind+' connection opened; screen, input and output are not recorded'});return async()=>jobs.update(id,{status:'succeeded',finishedAt:new Date(clock()).toISOString(),message:kind+' connection closed; screen, input and output were not recorded'});},async records(session){await initialized;sessions.set(session.user.username,session);return(await deployments.list()).map(publicRecord);},async operations(){await initialized;return(await jobs.list()).slice(0,10).map(jobView);},ready:initialized,tick};
}
