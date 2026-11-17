import {Router} from 'express';
import {randomBytes,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {createDeploymentStore} from './modules/deploy/deploymentStore.js';
import {declarationView} from './topologyServices.js';

export const DRILL_LABEL='user.anvilonix.drill';
const fail=(message,statusCode=400,extra={})=>{throw Object.assign(new Error(message),{statusCode,expose:true,...extra});};
const segment=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const enc=encodeURIComponent;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const seconds=ms=>Math.max(0,Math.round(ms/1000));
const upstream=e=>typeof e?.upstreamMessage==='string'&&e.upstreamMessage?e.upstreamMessage.replace(/\.$/,''):e?.expose?e.message.replace(/\.$/,''):'no confirmed reply';
const SETTLING=new Set(['initializing','starting']);

// drill-<instance>-<6 hex>, always a valid Incus name of at most 63 characters.
export function drillName(instance,suffix=randomBytes(3).toString('hex')){
 const base=instance.replace(/[^A-Za-z0-9-]/g,'-').slice(0,48).replace(/-+$/,'')||'instance';
 return `drill-${base}-${suffix}`;
}
// Ports from declared service URLs that depend directly on the instance. A suggestion only:
// a URL served through a gateway or forward may not match the port inside the guest.
export function suggestedPorts(services,instance){
 const id='inst:'+enc(instance),ports=new Set();
 for(const s of services||[])if(s.url&&s.dependsOn?.includes(id)){try{const u=new URL(s.url);ports.add(Number(u.port)||(u.protocol==='https:'?443:80));}catch{}}
 return [...ports].sort((a,b)=>a-b).slice(0,20);
}
export function drillOutcome(checks,expectedPorts){
 if(!checks||checks.agent!=='available')return{outcome:'inconclusive',missingPorts:[],summary:'The copy reached Running, but guest checks were unavailable (VMs need a responding agent).'};
 const listening=new Set(checks.listeningPorts||[]),missingPorts=checks.listeningPorts?expectedPorts.filter(p=>!listening.has(p)):[...expectedPorts];
 if(checks.init==='unsupported'){
  if(!expectedPorts.length)return{outcome:'inconclusive',missingPorts,summary:'The guest has no systemd and no expected ports were given; only Running is proven.'};
  return missingPorts.length?{outcome:'degraded',missingPorts,summary:`Expected port(s) ${missingPorts.join(', ')} were not listening.`}:{outcome:'passed',missingPorts,summary:'All expected ports were listening (no systemd status available).'};
 }
 const problems=[...(checks.init!=='running'?[`systemd reported ${checks.init}${checks.failedUnits?.length?` (failed: ${checks.failedUnits.slice(0,5).join(', ')})`:''}`]:[]),...(missingPorts.length?[`expected port(s) ${missingPorts.join(', ')} were not listening`]:[])];
 return problems.length?{outcome:'degraded',missingPorts,summary:problems.join('; ')+'.'}:{outcome:'passed',missingPorts,summary:`Booted, systemd running${expectedPorts.length?` and port(s) ${expectedPorts.join(', ')} listening`:''}.`};
}
const isCopy=(live,copy,drillId)=>live?.name===copy.name&&live.config?.['volatile.uuid']===copy.uuid&&live.config?.[DRILL_LABEL]===drillId;
const publicDrill=({requestId,...r})=>r;

// Restore drills run under the signed-in administrator's own Control and Backups identity.
// Each step is journaled; uncertain steps are never retried, and an interrupted drill is
// left for inspection with its copy listed under leftover drill copies.
export function createRestoreDrills({dataDir,getBackups,recoveryCall,clock=Date.now,sleep=wait,pollMs=5000,importTimeoutMs=4*3600000}){
 const drills=createDeploymentStore(join(dataDir,'drills.json')),reviews=new Map(),active=new Set(),router=Router();
 const initialized=(async()=>{for(const d of await drills.list())if(d.status==='running')await drills.update(d.id,{status:'needs-attention',finishedAt:new Date(clock()).toISOString(),message:'Dashboard restarted during this drill. Nothing was replayed; check leftover drill copies.'});})();
 const now=()=>new Date(clock()).toISOString();
 const instancePath=(serverId,name)=>`/api/servers/${enc(serverId)}/instances/${enc(name)}`;
 const alive=session=>{if(session.revoked||session.expires<=clock())fail('Sign-in ended during the drill',401,{sessionEnded:true});};
 const list=async()=>(await drills.list()).sort((a,b)=>(b.startedAt||'').localeCompare(a.startedAt||''));

 async function pollRestore(jobId){
  const started=clock();
  for(;;){
   let row=null;try{const raw=await getBackups().request('/api/status');row=(raw.restores||[]).find(r=>r.id===jobId);}catch{}
   if(row&&row.status!=='running')return row;
   if(clock()-started>importTimeoutMs)return{status:'timeout',message:'The import did not finish within the drill time limit.'};
   await sleep(pollMs);
  }
 }
 async function cleanup(session,rec,copy){
  try{
   alive(session);
   const live=await session.control.request(instancePath(rec.serverId,copy.name));
   if(!isCopy(live,copy,rec.drillId))return{cleanup:'failed',note:'The copy no longer matches the drill identity, so it was not deleted.'};
   await session.control.request(instancePath(rec.serverId,copy.name),{method:'DELETE',timeoutMs:300000});
   const rows=await session.control.request(`/api/servers/${enc(rec.serverId)}/instances`);
   return rows.some(i=>i.name===copy.name)?{cleanup:'failed',note:'Deletion could not be confirmed.'}:{cleanup:'deleted',note:'The drill copy was deleted.'};
  }catch(e){return{cleanup:'failed',note:`Cleanup did not complete (${upstream(e)}).`};}
 }
 async function run(session,rec,review){
  const update=patch=>drills.update(rec.id,patch);
  const started=clock(),timings={};let copy=null,result={outcome:'failed',summary:''},checks=null;
  try{
   await update({step:'import',message:'Restoring the archive as an isolated copy'});
   alive(session);
   const job=await recoveryCall(session,'apply',{...review.request,revision:review.revision,confirmName:review.restoreAs,requestId:rec.backupsRequestId});
   await update({backupsJobId:job.id});
   const restored=await pollRestore(job.id);timings.importSeconds=seconds(clock()-started);
   if(restored.status!=='success'){
    result={outcome:'failed',summary:`Import ended as ${restored.status}. ${restored.message||''}`.trim()};
    await update({outcome:'failed',timings,cleanup:'skipped-uncertain',status:'needs-attention',finishedAt:now(),message:result.summary+' Nothing was cleaned up automatically; check leftover drill copies.'});
    return;
   }
   copy={name:review.restoreAs,uuid:job.id};await update({copy,timings});
   const path=instancePath(rec.serverId,copy.name),bootStarted=clock(),deadline=bootStarted+rec.bootDeadlineSeconds*1000;
   const live=await session.control.request(path);
   if(!isCopy(live,copy,rec.drillId)||live.status!=='Stopped')fail('The restored copy does not match the drill identity or is not stopped');
   await update({step:'boot',message:'Starting the isolated copy'});
   alive(session);
   await session.control.request(`${path}/action`,{method:'POST',body:JSON.stringify({action:'start',force:false,timeout:60}),timeoutMs:90000});
   let running=false;
   while(!running&&clock()<=deadline){const state=await session.control.request(path);if(!isCopy(state,copy,rec.drillId))fail('The copy changed identity while booting');running=state.status==='Running';if(!running)await sleep(pollMs);}
   timings.bootSeconds=seconds(clock()-bootStarted);timings.recoverySeconds=seconds(clock()-started);
   if(!running){result={outcome:'failed',summary:`The copy did not reach Running within ${rec.bootDeadlineSeconds} seconds.`};return;}
   await update({step:'checks',message:'Checking the guest from inside',timings});
   const checksStarted=clock();
   for(;;){
    alive(session);
    checks=await session.control.request(`${path}/drill-checks`,{method:'POST',body:JSON.stringify({uuid:copy.uuid,drillId:rec.drillId}),timeoutMs:240000});
    if((checks.agent==='available'&&!SETTLING.has(checks.init))||clock()>deadline)break;
    await sleep(pollMs*2);
   }
   timings.checksSeconds=seconds(clock()-checksStarted);
   result=drillOutcome(checks,rec.expectedPorts);
  }catch(e){
   result=e.sessionEnded?{outcome:'inconclusive',summary:'Sign-in ended during the drill.'}:{outcome:'failed',summary:`The drill stopped at ${(await drills.get(rec.id))?.step||'a step'}: ${upstream(e)}.`};
  }finally{
   if(copy){
    const done=result.outcome&&rec.status!=='needs-attention';
    await update({step:'cleanup',message:'Deleting the drill copy'});
    const c=await cleanup(session,rec,copy);
    const stored={agent:checks?.agent??null,init:checks?.init??null,failedUnits:checks?.failedUnits??[],listeningPorts:checks?.listeningPorts??null,uptimeSeconds:checks?.uptimeSeconds??null,expectedPorts:rec.expectedPorts,missingPorts:result.missingPorts??[]};
    await update({outcome:result.outcome,checks:stored,timings,cleanup:c.cleanup,status:done&&c.cleanup==='deleted'?'completed':'needs-attention',step:'done',finishedAt:now(),message:`${result.summary} ${c.note}`.trim()});
   }else if((await drills.get(rec.id))?.status==='running')await update({outcome:result.outcome,timings,cleanup:'skipped-uncertain',status:'needs-attention',step:'done',finishedAt:now(),message:`${result.summary} No copy was confirmed; check leftover drill copies.`});
   active.delete(rec.serverId);session.cache=null;
  }
 }

 const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
 router.post('/preview',wrap(async(req,res)=>{
  await initialized;const b=req.body||{};
  for(const k of ['serverId','sourceId','instance','backupName','archiveTargetId','pool'])if(!segment(b[k]))fail('Choose a valid S3 recovery point, destination and storage pool');
  if(b.destinationSourceId!==undefined&&!segment(b.destinationSourceId))fail('Choose a registered destination');
  if(b.target!==undefined&&b.target!==null&&!segment(b.target))fail('Choose a valid cluster member');
  const drillId='drill-'+randomBytes(8).toString('hex'),restoreAs=drillName(b.instance);
  const request={serverId:b.serverId,sourceId:b.sourceId,destinationSourceId:b.destinationSourceId,instance:b.instance,backupName:b.backupName,archiveTargetId:b.archiveTargetId,pool:b.pool,target:b.target||null,isolateDevices:true,restoreAs,drillId};
  const review=await recoveryCall(req.dashboard,'preview',request);
  if(review?.drillId!==drillId||!review.isolation)fail('Update the Backups engine to run restore drills',409);
  let ports=[];try{ports=suggestedPorts((await declarationView(req.dashboard.control,b.serverId)).services,b.instance);}catch{}
  const reviewId=randomUUID();
  for(const [id,r] of reviews)if(r.expires<=clock())reviews.delete(id);
  if(reviews.size>=200)fail('Too many pending drill reviews; try again shortly',503);
  reviews.set(reviewId,{username:req.dashboard.user.username,expires:clock()+600000,request,revision:review.revision,restoreAs,drillId});
  res.set('Cache-Control','no-store').json({reviewId,drillId,restoreAs,instance:b.instance,backupName:b.backupName,pool:review.pool,target:review.target||null,bytes:review.bytes,
   maskedDevices:review.isolation.maskedDevices||[],warnings:review.warnings||[],suggestedPorts:ports,bootDeadlineSeconds:300});
 }));
 router.post('/apply',wrap(async(req,res)=>{
  await initialized;const b=req.body||{},session=req.dashboard;
  if(typeof b.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(b.requestId))fail('A valid drill request ID is required');
  const prior=(await drills.list()).find(d=>d.requestId===b.requestId&&d.username===session.user.username);if(prior)return res.json(publicDrill(prior));
  const review=reviews.get(b.reviewId);
  if(!review||review.username!==session.user.username||review.expires<=clock())fail('This drill review expired. Review it again.',409);
  if(b.confirmName!==review.request.instance)fail('Type the source instance name to confirm');
  const ports=b.expectedPorts??[],deadlineSeconds=b.bootDeadlineSeconds??300;
  if(!Array.isArray(ports)||ports.length>20||ports.some(p=>!Number.isInteger(p)||p<1||p>65535))fail('Enter up to 20 expected TCP ports between 1 and 65535');
  if(!Number.isInteger(deadlineSeconds)||deadlineSeconds<60||deadlineSeconds>900)fail('Boot deadline must be 60–900 seconds');
  const serverId=review.request.serverId;
  if(active.has(serverId)||(await drills.list()).some(d=>d.serverId===serverId&&d.status==='running'))fail('A restore drill is already running on this connection.',409);
  if((await drills.list()).length>=5000)fail('Drill history capacity reached',503);
  alive(session);
  const rec={id:randomUUID(),requestId:b.requestId,backupsRequestId:'drill-'+randomBytes(12).toString('hex'),drillId:review.drillId,serverId,sourceId:review.request.sourceId,instance:review.request.instance,
   backupName:review.request.backupName,archiveTargetId:review.request.archiveTargetId,restoreAs:review.restoreAs,pool:review.request.pool,target:review.request.target,
   username:session.user.username,startedAt:now(),status:'running',step:'queued',outcome:null,cleanup:'pending',expectedPorts:[...new Set(ports)].sort((a,b)=>a-b),bootDeadlineSeconds:deadlineSeconds,timings:{},message:'Waiting to start'};
  active.add(serverId);reviews.delete(b.reviewId);
  try{await drills.add(rec);}catch(e){active.delete(serverId);throw e;}
  Promise.resolve().then(()=>run(session,rec,review)).catch(()=>{});
  res.status(202).json(publicDrill(rec));
 }));
 router.get('/',wrap(async(req,res)=>{
  await initialized;const serverId=req.query.serverId;if(serverId!==undefined&&!segment(serverId))fail('Invalid connection');
  res.set('Cache-Control','no-store').json((await list()).filter(d=>!serverId||d.serverId===serverId).slice(0,100).map(publicDrill));
 }));
 // Instances that carry the drill label: interrupted drills, or copies whose cleanup failed.
 router.get('/leftovers',wrap(async(req,res)=>{
  await initialized;const {serverId}=req.query;if(!segment(serverId))fail('Choose a connection');
  const rows=(await req.dashboard.control.request(`/api/servers/${enc(serverId)}/instances`)).filter(i=>typeof i.name==='string'&&i.name.startsWith('drill-')).slice(0,20);
  const running=new Set((await drills.list()).filter(d=>d.status==='running'&&d.serverId===serverId).map(d=>d.restoreAs));
  const copies=[];for(const row of rows){const live=await req.dashboard.control.request(instancePath(serverId,row.name));const drillId=live.config?.[DRILL_LABEL];if(drillId)copies.push({name:live.name,uuid:live.config['volatile.uuid']||null,status:live.status,drillId,createdAt:live.created_at||null,active:running.has(live.name)});}
  res.set('Cache-Control','no-store').json({serverId,copies});
 }));
 router.post('/leftovers/:name/delete',wrap(async(req,res)=>{
  await initialized;const {name}=req.params,{serverId,expectedUuid,confirmName}=req.body||{},session=req.dashboard;
  if(!segment(serverId)||!name.startsWith('drill-')||!segment(name))fail('Choose a drill copy');
  if(confirmName!==name||typeof expectedUuid!=='string'||!expectedUuid)fail('Confirm the exact drill copy name');
  if((await drills.list()).some(d=>d.status==='running'&&d.serverId===serverId&&d.restoreAs===name))fail('This copy belongs to a running drill.',409);
  const live=await session.control.request(instancePath(serverId,name));
  if(!live.config?.[DRILL_LABEL]||live.config['volatile.uuid']!==expectedUuid)fail('This instance is not the reviewed drill copy. Refresh and check it.',409);
  const c=await cleanup(session,{serverId,drillId:live.config[DRILL_LABEL]},{name,uuid:expectedUuid});
  if(c.cleanup!=='deleted')fail(c.note,409);
  for(const d of await drills.list())if(d.serverId===serverId&&d.restoreAs===name&&d.cleanup!=='deleted')await drills.update(d.id,{cleanup:'deleted',status:d.outcome?'completed':'needs-attention',message:`${d.message} Drill copy deleted later by ${session.user.username}.`});
  res.json({ok:true,name});
 }));
 return{router,ready:initialized,list};
}
