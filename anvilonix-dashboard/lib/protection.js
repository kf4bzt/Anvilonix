import {Router} from 'express';
const count=v=>Number.isFinite(v)&&v>=0?Math.floor(v):0;
const list=v=>Array.isArray(v)?v:[];
export const fingerprint=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
export const origin=v=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/'?u.origin:null;}catch{return null;}};
// Control and Backups register each Incus server separately; this reports where the two
// registries disagree. Read-only: it never changes either side.
export function connectionConsistency(servers,allSources) {
  const sources=list(allSources).filter(s=>s&&s.type==='incus'),key=v=>`${origin(v.apiUrl)}|${fingerprint(v.fingerprint)}`;
  const connections=list(servers).map(s=>{
    const o=origin(s.apiUrl),k=key(s),matches=sources.filter(x=>key(x)===k),sameEndpoint=sources.filter(x=>origin(x.apiUrl)===o&&key(x)!==k),duplicates=servers.filter(x=>x!==s&&key(x)===k);
    const state=!o?'invalid-endpoint':duplicates.length?'duplicate-connection':matches.length>1?'ambiguous':matches.length?'matched':sameEndpoint.length?'fingerprint-mismatch':'no-source';
    return {id:String(s.id),name:String(s.name||s.id),apiUrl:String(s.apiUrl||''),state,sources:[...matches,...sameEndpoint].map(x=>({id:String(x.id),name:String(x.name||x.id)}))};
  });
  const known=new Set(list(servers).map(key)),origins=new Set(list(servers).map(s=>origin(s.apiUrl)));
  return {connections,orphans:sources.filter(x=>!known.has(key(x))).map(x=>({id:String(x.id),name:String(x.name||x.id),apiUrl:String(x.apiUrl||''),reason:origins.has(origin(x.apiUrl))?'fingerprint-mismatch':'no-connection'}))};
}
export function protectionView(raw,servers=[],fleet=[]) {
  const targets=list(raw.backupDestinations?.targets).map(t=>({id:t.id,name:t.name,type:t.type}));
  const sources=list(raw.sources).map(s=>{const matches=s.type==='incus'&&origin(s.apiUrl)&&fingerprint(s.fingerprint)?servers.filter(v=>origin(v.apiUrl)===origin(s.apiUrl)&&fingerprint(v.fingerprint)===fingerprint(s.fingerprint)):[];const duplicate=list(raw.sources).filter(v=>v.type==='incus'&&origin(v.apiUrl)===origin(s.apiUrl)&&fingerprint(v.fingerprint)===fingerprint(s.fingerprint)).length>1;return {id:s.id,name:s.name,type:s.type,serverId:matches.length===1&&!duplicate?matches[0].id:null,mapping:matches.length===1&&!duplicate?'matched':matches.length>1||duplicate?'ambiguous':'unmatched'};});
  const bind=r=>{const s=sources.find(s=>s.id===r.sourceId);return {sourceId:r.sourceId,instance:r.instance,sourceName:s?.name||`Unregistered ${String(r.sourceId).slice(0,8)}`,sourcePresent:!!s,serverId:s?.serverId||null};};
  const schedules=list(raw.schedules).map(r=>{const s=r.schedule||{};return {...bind(r),enabled:s.enabled===true,replacedBy:s.replacedBy||null,kind:['hourly','daily','weekly'].includes(s.kind)?s.kind:null,hour:s.hour,minute:s.minute,weekday:s.weekday,nextDueAt:s.nextDueAt||null,lastRunAt:s.lastRunAt||null,targetId:s.targetId||null,destinationMode:s.destinationMode||(s.targetId?'target':'local'),archiveLimitGiB:Number.isInteger(s.archiveLimitGiB)&&s.archiveLimitGiB>=1&&s.archiveLimitGiB<=312?s.archiveLimitGiB:null,pairIndependentData:s.pairIndependentData===true,dataArchiveLimitGiB:s.dataArchiveLimitGiB,pairedVolumes:list(s.pairedVolumes).slice(0,8).map(v=>({pool:v.pool,volume:v.volume,path:v.path})),includeSnapshots:s.includeSnapshots!==false,scope:s.scope==='system'?'system':'full',portable:!!s.portable,retention:{keepLast:count(s.retention?.keepLast),keepDays:count(s.retention?.keepDays)}};});
  const runs=list(raw.runs).slice(0,100).map(r=>({...bind(r),id:r.id,name:r.name,status:r.status,pairedComponents:list(r.pairedComponents).slice(0,9).map(c=>({kind:c.kind,pool:c.pool,volume:c.volume,path:c.path,status:c.status,archiveId:c.archiveId,name:c.name,bytes:c.bytes})),coverage:r.coverage?{scope:['full','system'].includes(r.coverage.scope)?r.coverage.scope:null,includeSnapshots:r.coverage.includeSnapshots===true,boundBytes:Number.isSafeInteger(r.coverage.boundBytes)?r.coverage.boundBytes:null,includedVolumes:Array.isArray(r.coverage.includedVolumes)?r.coverage.includedVolumes.filter(v=>typeof v==='string').slice(0,128):[],excludedVolumes:Array.isArray(r.coverage.excludedVolumes)?r.coverage.excludedVolumes.filter(v=>typeof v==='string').slice(0,128):[]}:null,diagnostics:r.diagnostics?{host:r.diagnostics.host,phase:r.diagnostics.phase,sampleCount:count(r.diagnostics.sampleCount),pressureCount:count(r.diagnostics.pressureCount),unavailableCount:count(r.diagnostics.unavailableCount),minHeadroomBytes:r.diagnostics.minHeadroomBytes,maxLoadPerThread:r.diagnostics.maxLoadPerThread}:null,safetyReason:r.safetyReason||null,cancellation:r.cancellation?{at:r.cancellation.at||null,username:String(r.cancellation.username||'').slice(0,128),lockReleased:r.cancellation.lockReleased===true}:null,interrupted:r.interrupted===true,startedAt:r.startedAt,finishedAt:r.finishedAt,bytes:r.bytes,remoteStatus:r.remoteStatus||null,destination:{mode:r.destination?.mode||'policy',targetId:r.destination?.targetId||null}}));
  const resources=list(raw.resources).map(r=>({...bind(r),latestBackup:r.latestBackup?{name:r.latestBackup.name,bytes:r.latestBackup.bytes,createdAt:r.latestBackup.createdAt}:null,backupCount:count(r.backupCount),localCount:count(r.localCount??r.backupCount),remoteCount:count(r.remoteCount),lastRun:r.lastRun?{status:r.lastRun.status,remoteStatus:r.lastRun.remoteStatus||null}:null}));
  const coverage=fleet.flatMap(server=>server.instances.map(i=>{const s=sources.filter(s=>s.serverId===server.id),resource=s.length===1?resources.find(r=>r.sourceId===s[0].id&&r.instance===i.name):null,schedule=s.length===1?schedules.find(r=>r.sourceId===s[0].id&&r.instance===i.name):null;return {serverId:server.id,serverName:server.name,instance:i.name,type:i.type,status:i.status,sourceId:s.length===1?s[0].id:null,sourceName:s.length===1?s[0].name:null,backupCount:resource?.backupCount||0,latestBackup:resource?.latestBackup||null,schedule:schedule||null,coverage:s.length!==1?'unmapped':resource?.backupCount>0?'stored':schedule?.enabled?'scheduled-empty':'missing'};}));
  const sizeTrends=list(raw.sizeTrends).filter(t=>t&&typeof t.instance==='string'&&Number.isInteger(t.limitGiB)).slice(0,500).map(t=>({...bind(t),limitGiB:t.limitGiB,latestBytes:Number.isFinite(t.latestBytes)?t.latestBytes:null,latestAt:t.latestAt||null,percent:Number.isFinite(t.percent)?t.percent:null,growthBytesPerDay:Number.isFinite(t.growthBytesPerDay)?t.growthBytesPerDay:null,daysToLimit:Number.isFinite(t.daysToLimit)?t.daysToLimit:null,overLimitAt:t.overLimitAt||null,samples:count(t.samples)}));
  return {sizeTrends,schedulersPaused:raw.schedulersPaused===true,backupSafety:raw.backupSafety?{blocked:raw.backupSafety.blocked===true,queued:count(raw.backupSafety.queued),active:raw.backupSafety.active?{instance:raw.backupSafety.active.instance,host:raw.backupSafety.active.host}:null,nextAllowedAt:raw.backupSafety.nextAllowedAt||null}:null,sources,resources,schedules,runs,coverage,targets,directS3:raw.capabilities?.directS3===true,volumeS3:raw.capabilities?.customVolumeS3===true,nativePostgres:raw.capabilities?.nativePostgres===true,pairedSchedules:raw.capabilities?.pairedSchedules===true,recoveryChecklist:raw.capabilities?.recoveryChecklist===true,recoveryAssembly:raw.capabilities?.recoveryAssembly===true,recoveryAttachReadOnly:raw.capabilities?.recoveryAttachReadOnly===true,isolatedSystemRestore:raw.capabilities?.isolatedSystemRestore===true,cancelRunAvailable:raw.capabilities?.backupRunCancel===true,recoveryReviewAvailable:raw.capabilities?.recoveryReview===true,recoveryChecks:raw.capabilities?.recoveryChecks===true,recoveryAvailable:raw.capabilities?.recoveryAsNew===true,recoveryDestinationSelection:raw.capabilities?.recoveryDestinationSelection===true,restores:list(raw.restores).slice(0,100).map(r=>({isolateDevices:r.isolateDevices===true,id:r.id,sourceId:r.sourceId,destinationSourceId:r.destinationSourceId||r.sourceId,destinationName:r.destinationName||sources.find(s=>s.id===(r.destinationSourceId||r.sourceId))?.name||'Unregistered destination',instance:r.instance,backupName:r.backupName,restoreAs:r.restoreAs,pool:r.pool,target:r.target,validationChecks:list(r.validationChecks).slice(0,6).filter(c=>c&&['files','boot','application'].includes(c.kind)&&['passed','failed'].includes(c.result)&&['copy','clone'].includes(c.scope)&&typeof c.subject==='string'&&/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(c.subject)&&Number.isFinite(Date.parse(c.at))).map(c=>({kind:c.kind,result:c.result,scope:c.scope,subject:c.subject,at:c.at,username:c.username})),reviewCount:count(r.reviewCount),lastReview:r.lastReview?{at:r.lastReview.at,username:r.lastReview.username}:null,status:['running','success','needs-review'].includes(r.status)?r.status:'needs-review',startedAt:r.startedAt,finishedAt:r.finishedAt,username:r.username,message:r.status==='success'?'Imported; stopped and autostart disabled. Review guest networking before starting. Application health unverified.':r.status==='running'?'Import in progress.':'Outcome uncertain. Inspect the destination and Incus operations before retrying.'})),storage:{bytesUsed:raw.storage?.bytesUsed,backupCount:raw.storage?.backupCount===undefined?undefined:count(raw.storage.backupCount)+resources.reduce((n,r)=>n+r.remoteCount,0)},scheduleCount:schedules.length,hostCollectorsAvailable:raw.capabilities?.hostCollectors===true,diagnosticsAvailable:raw.capabilities?.backupDiagnostics===true,historyAvailable:raw.capabilities?.protectionInventory===true,restoreVerification:'Not reported by Backups API',unreachableServers:fleet.filter(s=>!s.reachable).map(s=>({id:s.id,name:s.name}))};
}
export function createProtectionRouter({volumeRequest,getBackups,scheduleRequest,policyRequest,deletionRequest,destinationRequest,recoveryRequest,backupRequest}) {
  // Restore-as-new (and restore drills) against a uniquely matched destination with its pinned identity.
  async function recoveryCall(session,action,b){
    const raw=await getBackups().request('/api/status'),servers=await session.control.request('/api/servers');
    const source=protectionView(raw,servers).sources.find(s=>s.id===(b.destinationSourceId||b.sourceId)&&s.serverId===b.serverId&&s.mapping==='matched');
    if(!source)throw Object.assign(new Error('Choose a uniquely matched Incus recovery destination'),{statusCode:409,expose:true});
    if(raw.capabilities?.recoveryAsNew!==true)throw Object.assign(new Error('Update the Backups engine to enable recovery'),{statusCode:503,expose:true});
    const current=raw.sources.find(s=>s.id===source.id);
    const result=await recoveryRequest(session,action,{sourceId:b.sourceId,destinationSourceId:b.destinationSourceId===undefined?undefined:source.id,pool:b.pool,target:b.target,instance:b.instance,backupName:b.backupName,archiveTargetId:b.archiveTargetId,isolateDevices:b.isolateDevices,restoreAs:b.restoreAs,revision:b.revision,confirmName:b.confirmName,requestId:b.requestId,...(b.drillId!==undefined?{drillId:b.drillId}:{}),expectedSource:{apiUrl:current.apiUrl,fingerprint:current.fingerprint}});
    session.cache=null;return result;
  }
  const router=Router();
  router.post('/volumes/:action',async(req,res,next)=>{try{
   const action=req.params.action;if(!['database-list','database-discover','database-preview','database-apply','recovery-plan','list','preview','apply','history','discover','restore-options','restore-preview','restore-apply','inspect','assembly-review','attach-preview','attach-apply'].includes(action))return res.sendStatus(404);
   if(!volumeRequest)return res.status(503).json({error:'Volume protection unavailable'});
   const b=req.body||{},raw=await getBackups().request('/api/status'),servers=await req.dashboard.control.request('/api/servers');
   const mapped=protectionView(raw,servers).sources.find(s=>s.id===b.sourceId&&s.serverId===b.serverId&&s.mapping==='matched');if(!mapped)return res.status(409).json({error:'Choose a uniquely matched Incus source'});
   const source=raw.sources.find(s=>s.id===mapped.id);
   const body={sourceId:source.id,instance:b.instance,database:b.database,pool:b.pool,volume:b.volume,member:b.member,includeSnapshots:b.includeSnapshots,archiveLimitGiB:b.archiveLimitGiB,portable:b.portable,targetId:b.targetId,archiveId:b.archiveId,restoreAs:b.restoreAs,jobId:b.jobId,volumeJobId:b.volumeJobId,device:b.device,acknowledgeIndependentData:b.acknowledgeIndependentData,revision:b.revision,confirmName:b.confirmName,requestId:b.requestId,expectedSource:{apiUrl:source.apiUrl,fingerprint:source.fingerprint}};
   const result=await volumeRequest(req.dashboard,action,body);req.dashboard.cache=null;res.status(['database-apply','apply','restore-apply','attach-apply'].includes(action)?202:200).json(result);
  }catch(e){next(e);}});

  router.post('/backups/:action',async(req,res,next)=>{
    try{
      if(!['preview','apply','inspect-run','review-run','inspect-cancel','cancel-run'].includes(req.params.action))return res.sendStatus(404);
      if(!backupRequest)return res.status(503).json({error:'Reviewed backups unavailable'});
      const b=req.body||{},backups=getBackups();if(!backups)return res.status(503).json({error:'Backups unavailable'});
      const raw=await backups.request('/api/status'),servers=await req.dashboard.control.request('/api/servers');
      const mapped=protectionView(raw,servers).sources.find(s=>s.id===b.sourceId&&s.serverId===b.serverId&&s.mapping==='matched');
      if(!mapped)return res.status(409).json({error:'Choose a uniquely matched Incus source'});
      const source=raw.sources.find(s=>s.id===mapped.id);
      const result=await backupRequest(req.dashboard,req.params.action,{sourceId:source.id,instance:b.instance,runId:b.runId,note:b.note,scope:b.scope,includeSnapshots:b.includeSnapshots,archiveLimitGiB:b.archiveLimitGiB,destination:b.destination,revision:b.revision,confirmName:b.confirmName,requestId:b.requestId,acknowledgeExcludedData:b.acknowledgeExcludedData,expectedSource:{apiUrl:source.apiUrl,fingerprint:source.fingerprint}});
      req.dashboard.cache=null;res.status(req.params.action==='apply'?202:200).json(result);
    }catch(e){next(e);}
  });
  router.get('/host-collectors' ,async(req,res,next)=>{
    try{const b=getBackups();if(!b)return res.status(503).json({error:'Backups unavailable'});res.json(await b.request('/api/status/host-collectors'));}catch(e){next(e);}
  });
  router.get('/runs/:id/diagnostics',async(req,res,next)=>{
    try{
      if(!/^[A-Za-z0-9-]{1,80}$/.test(req.params.id))return res.status(400).json({error:'Invalid backup run ID'});
      const backups=getBackups();if(!backups)return res.status(503).json({error:'Backups integration unavailable'});
      res.json(await backups.request('/api/status/backup-runs/'+encodeURIComponent(req.params.id)+'/diagnostics'));
    }catch(e){next(e);}
  });
  router.post('/recovery/:action',async(req,res,next)=>{
    try{
      if(!['options','preview','apply','inspect','review'].includes(req.params.action))return res.sendStatus(404);
      if(!recoveryRequest)return res.status(503).json({error:'Recovery shared sign-in is not configured'});
      const backups=getBackups();if(!backups)return res.status(503).json({error:'Backups integration is not configured'});
      const b=req.body||{},raw=await backups.request('/api/status'),servers=await req.dashboard.control.request('/api/servers');
      if(['inspect','review'].includes(req.params.action)){
        if(raw.capabilities?.recoveryReview!==true)return res.status(503).json({error:'Update the Backups engine to enable recovery review'});
        if(b.check!==undefined&&raw.capabilities?.recoveryChecks!==true)return res.status(409).json({error:'Update the Backups engine before recording structured checks'});
        const job=list(raw.restores).find(r=>r.id===b.jobId);if(!job)return res.status(404).json({error:'Recovery job not found in the current inventory'});
        const mapped=protectionView(raw,servers).sources.find(s=>s.id===(job.destinationSourceId||job.sourceId)&&s.mapping==='matched');
        const current=mapped?raw.sources.find(s=>s.id===mapped.id):null;
        const result=await recoveryRequest(req.dashboard,req.params.action,{jobId:job.id,revision:b.revision,note:b.note,...(b.check!==undefined?{check:b.check}:{}),confirmName:b.confirmName,requestId:b.requestId,expectedSource:current?{apiUrl:current.apiUrl,fingerprint:current.fingerprint}:null});
        req.dashboard.cache=null;return res.json(result);
      }
      // Restore drills only reach Backups through restoreDrills.js, never directly from the browser.
      if(b.drillId!==undefined)return res.status(400).json({error:'Start restore drills from the drill review'});
      res.json(await recoveryCall(req.dashboard,req.params.action,b));
    }catch(e){next(e);}
  });
  router.post('/schedules/:action',async(req,res,next)=>{
    try{
      if(!['preview','apply'].includes(req.params.action))return res.sendStatus(404);
      if(!scheduleRequest)return res.status(503).json({error:'Backups shared sign-in is not configured'});
      const backups=getBackups();if(!backups)return res.status(503).json({error:'Backups integration is not configured'});
      const b=req.body||{},raw=await backups.request('/api/status'),servers=await req.dashboard.control.request('/api/servers');
      const source=protectionView(raw,servers).sources.find(s=>s.id===b.sourceId&&s.serverId===b.serverId&&s.mapping==='matched');
      if(!source)return res.status(409).json({error:'Source does not match this Incus connection. Refresh and review.'});
      const current=raw.sources.find(s=>s.id===source.id);
      const result=await scheduleRequest(req.dashboard,req.params.action,{sourceId:source.id,instance:b.instance,repairFrom:b.repairFrom||null,schedule:b.schedule,revision:b.revision,sourceRevision:b.sourceRevision,confirmName:b.confirmName,requestId:b.requestId,expectedSource:{apiUrl:current.apiUrl,fingerprint:current.fingerprint}});
      req.dashboard.cache=null;res.json(result);
    }catch(e){next(e);}
  });
  router.post('/policies/:action',async(req,res,next)=>{
    try{
      if(!['options','preview','apply'].includes(req.params.action))return res.sendStatus(404);
      if(!policyRequest)return res.status(503).json({error:'Backups shared sign-in is not configured'});
      const backups=getBackups();if(!backups)return res.status(503).json({error:'Backups integration is not configured'});
      const b=req.body||{},raw=await backups.request('/api/status'),servers=await req.dashboard.control.request('/api/servers');
      const source=protectionView(raw,servers).sources.find(s=>s.id===b.sourceId&&s.serverId===b.serverId&&s.mapping==='matched');
      if(!source)return res.status(409).json({error:'Source does not match this Incus connection. Refresh and review.'});
      const current=raw.sources.find(s=>s.id===source.id);
      const result=await policyRequest(req.dashboard,req.params.action,{sourceId:source.id,policy:b.policy,revision:b.revision,confirmName:b.confirmName,expectedSource:{apiUrl:current.apiUrl,fingerprint:current.fingerprint}});
      req.dashboard.cache=null;res.json(result);
    }catch(e){next(e);}
  });
  router.post('/backup-deletion/:action',async(req,res,next)=>{
    try{
      if(!['preview','apply'].includes(req.params.action))return res.sendStatus(404);
      if(!deletionRequest)return res.status(503).json({error:'Backups shared sign-in is not configured'});
      const backups=getBackups();if(!backups)return res.status(503).json({error:'Backups integration is not configured'});
      const b=req.body||{},raw=await backups.request('/api/status'),servers=await req.dashboard.control.request('/api/servers');
      const source=protectionView(raw,servers).sources.find(s=>s.id===b.sourceId&&s.serverId===b.serverId&&s.mapping==='matched');
      if(!source)return res.status(409).json({error:'Source does not match this Incus connection. Refresh and review.'});
      const current=raw.sources.find(s=>s.id===source.id);
      const result=await deletionRequest(req.dashboard,req.params.action,{sourceId:source.id,instance:b.instance,backupName:b.backupName,revision:b.revision,confirmName:b.confirmName,acknowledgeLastCopy:b.acknowledgeLastCopy,requestId:b.requestId,expectedSource:{apiUrl:current.apiUrl,fingerprint:current.fingerprint}});
      req.dashboard.cache=null;res.json(result);
    }catch(e){next(e);}
  });
  router.get('/connection-consistency',async(req,res,next)=>{
    try{
      const backups=getBackups();if(!backups)return res.status(503).json({error:'Backups integration is not configured'});
      const [raw,servers]=await Promise.all([backups.request('/api/status'),req.dashboard.control.request('/api/servers')]);
      if(!Array.isArray(servers)||!Array.isArray(raw.sources))return res.status(503).json({error:'Connection inventories are unavailable'});
      res.json({checkedAt:new Date().toISOString(),...connectionConsistency(servers,raw.sources)});
    }catch(e){next(e);}
  });
  router.post('/destinations/:action',async(req,res,next)=>{
    try{
      if(!['list','test','save','delete'].includes(req.params.action))return res.sendStatus(404);
      if(!destinationRequest)return res.status(503).json({error:'Backups shared sign-in is not configured'});
      const b=req.body||{};
      res.json(await destinationRequest(req.dashboard,req.params.action,{id:b.id,name:b.name,config:b.config,secret:b.secret,confirmName:b.confirmName}));
    }catch(e){next(e);}
  });
  router.get('/recovery-points/:sourceId/:name',async(req,res,next)=>{
    try{const {sourceId,name}=req.params,valid=v=>/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');if(!valid(sourceId)||!valid(name))return res.status(400).json({error:'Invalid backup resource'});const offset=Number(req.query.offset||0);if(!Number.isInteger(offset)||offset<0||offset>100000)return res.status(400).json({error:'Invalid page'});const backups=getBackups();if(!backups)return res.status(503).json({error:'Backups integration is not configured'});
      const d=await backups.request(`/api/status/recovery-points/${encodeURIComponent(sourceId)}/${encodeURIComponent(name)}?offset=${offset}&limit=25`);
      if(!Array.isArray(d.points)||d.points.length>25||d.sourceId!==sourceId||d.instance!==name||!Number.isInteger(d.total)||d.total<0||(d.nextOffset!==null&&(!Number.isInteger(d.nextOffset)||d.nextOffset<=offset||d.nextOffset>100000)))throw new Error('Invalid backup inventory');
      res.json({sourceId,instance:name,total:d.total,offset,nextOffset:d.nextOffset,points:d.points.map(p=>({name:p.name,bytes:p.bytes,createdAt:p.createdAt,location:p.location==='s3'?'s3':'local',targetId:p.location==='s3'?p.targetId:undefined,verifiedAt:p.location==='s3'?p.verifiedAt:undefined,restoreVerification:'not-reported'}))});
    }catch(e){next(e);}
  });
  router.recoveryCall=(session,action,b)=>{if(!recoveryRequest||!getBackups())throw Object.assign(new Error('Backups recovery is not configured'),{statusCode:503,expose:true});return recoveryCall(session,action,b);};
  return router;
}
