import {reviewPairedBackup} from '../lib/pairedBackup.js';
import {backupCoverage} from '../lib/backupCoverage.js';
import {Router} from 'express';
import {createHash} from 'node:crypto';
import {asyncHandler} from '../lib/asyncHandler.js';
import {parseSchedule,nextDue} from '../lib/backupSchedule.js';
import {decryptSecret} from '../lib/secretBox.js';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
export function workspaceSchedules({getSourceStore,getBackupStore,getUserStore,getAnvilonixSecret,incusClientFactory,env=process.env,fetcher=fetch}) {
 const router=Router();
 router.post('/api/workspace-schedules/:action',asyncHandler(async(req,res)=>{
  const {action}=req.params;if(!['preview','apply'].includes(action))return res.sendStatus(404);
  const {SSO_SECRET:secret,SSO_APP_ID:app,SSO_DASHBOARD_INTERNAL_URL:internal,SSO_DASHBOARD_URL:dashboard}=env;
  if(!secret||app!=='backups'||!(internal||dashboard))fail('Shared sign-in is not configured',503);
  const b=req.body||{};if(typeof b.code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.code))fail('Workspace authorization required',401);
  const reply=await fetcher(new URL('/internal/sso/redeem',internal||dashboard),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify({app,code:b.code}),redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!reply.ok)fail('Workspace authorization expired',401);
  const identity=await reply.json();if(identity.role!=='admin'||identity.scope!=='schedule-management'||typeof identity.username!=='string')fail('Workspace authorization rejected',403);
  const user=await getUserStore().getByUsername(identity.username);if(!user||!['operator','admin'].includes(user.role))fail('Backups operator access required',403);
  const {sourceId,instance,repairFrom}=b;
  if(!valid(sourceId)||!valid(instance)||(repairFrom&&!valid(repairFrom))||repairFrom===sourceId)fail('Invalid schedule resource');
  const store=getBackupStore(),sources=await getSourceStore().list(),source=sources.find(s=>s.id===sourceId);
  if(!source||source.type!=='incus')fail('Choose a registered Incus source',409);
  if(!b.expectedSource||source.apiUrl!==b.expectedSource.apiUrl||pin(source.fingerprint)!==pin(b.expectedSource.fingerprint))fail('Source identity changed. Refresh.',409);
  if(repairFrom&&sources.some(s=>s.id===repairFrom))fail('Repair is only available for removed sources',409);
  const target=await store.getSchedule(sourceId,instance),old=repairFrom?await store.getSchedule(repairFrom,instance):null;
  if(repairFrom&&(!old||target))fail('Repair requires an old schedule and an empty destination schedule',409);
  const raw=await getSourceStore().getRaw(sourceId),cred=decryptSecret(raw.credEnc,getAnvilonixSecret());
  const instances=await incusClientFactory({...source,...cred}).listInstances();if(!instances.some(i=>i.name===instance))fail('Instance is no longer present on this source',409);
  const input=b.schedule||{};
  if(target?.pairIndependentData&&typeof input.pairIndependentData!=='boolean')fail('Choose paired data coverage explicitly',400);
  if(typeof input.enabled!=='boolean'||typeof input.portable!=='boolean'||!['hourly','daily','weekly'].includes(input.kind))fail('Invalid schedule settings');
  for(const [k,max]of [['hour',23],['minute',59],['weekday',6],['keepLast',1000],['keepDays',3650]])if(!Number.isInteger(input[k])||input[k]<0||input[k]>max)fail(`Invalid ${k}`);
  if(input.targetId!==null&&(!valid(input.targetId)||!await store.getTarget(input.targetId)))fail('Destination is no longer available',409);
  const schedule=parseSchedule(input);
  if(schedule.destinationMode==='s3'){
   const destination=await store.getTarget(schedule.targetId);
   if(destination?.type!=='s3')fail('S3 only requires an S3-compatible target',400);
   if((schedule.retention.keepLast||schedule.retention.keepDays)&&schedule.pairIndependentData)fail('Paired S3 schedules keep every archive; set both retention limits to zero',400);
   const member=instances.find(i=>i.name===instance)?.location||'';
   const info=await incusClientFactory({...source,...cred}).getServerInfo(member);
   if(!info.api_extensions?.includes('direct_backup'))fail('Incus member does not support direct backup streaming');
  }
  if(target?.pairIndependentData&&input.pairIndependentData===false)Object.assign(schedule,{pairedIdentity:null,pairedVolumes:[],dataArchiveLimitGiB:null});
  let pairing;
  if(schedule.pairIndependentData){
   pairing=await reviewPairedBackup({source,client:incusClientFactory({...source,...cred}),instance,schedule,reviewCoverage:backupCoverage});
   schedule.pairedIdentity=pairing.identity;
   schedule.pairedVolumes=pairing.bindings;
  }
  const revision=hash({target,old}),sourceRevision=hash({id:source.id,apiUrl:source.apiUrl,fingerprint:pin(source.fingerprint),...(schedule.destinationMode==='s3'?{destination:await store.getTarget(schedule.targetId),...(pairing?{pairedRevision:pairing.revision}:{})}:{})});
  if(action==='preview')return res.json({sourceId,sourceName:source.name,instance,repairFrom:repairFrom||null,revision,sourceRevision,schedule,...(pairing?{pairingWarnings:pairing.warnings}:{}),nextDueAt:schedule.enabled?nextDue(schedule,Date.now()):null,overridesPolicy:target?.origin==='policy'});
  if(b.sourceRevision!==sourceRevision)fail('Source changed since review. Refresh.',409);
  if(b.confirmName!==instance)fail('Confirm the exact instance name');
  if(typeof b.requestId!=='string'||!/^[a-zA-Z0-9-]{16,80}$/.test(b.requestId)||typeof b.revision!=='string')fail('Review the schedule before saving');
  const digest=hash({sourceId,instance,repairFrom:repairFrom||null,schedule,revision:b.revision});
  const saved=await store.saveWorkspaceSchedule({sourceId,instance,repairFrom,schedule:{...schedule,nextDueAt:schedule.enabled?nextDue(schedule,Date.now()):null},revision:b.revision,username:user.username,requestId:b.requestId,digest});
  res.json(saved);
 }));
 router.use((err,req,res,next)=>res.status(err.expose?err.statusCode:502).json({error:err.expose?err.message:'Schedule operation unavailable. Refresh and inspect the current schedule before retrying.'}));
 return router;
}
