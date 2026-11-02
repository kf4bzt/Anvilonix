import {Router} from 'express';
import {createHash} from 'node:crypto';
import {asyncHandler} from '../lib/asyncHandler.js';
import {parseSchedule} from '../lib/backupSchedule.js';
import {ensurePolicySchedules} from '../lib/policySync.js';
import {decryptSecret} from '../lib/secretBox.js';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
const LIST_CAP=200;
// A source-wide policy gives every instance without its own schedule a copy of one
// schedule. This workspace route reviews that blast radius before anything is written.
export function workspacePolicies({getSourceStore,getBackupStore,getUserStore,getAnvilonixSecret,incusClientFactory,env=process.env,fetcher=fetch}) {
 const router=Router();
 router.post('/api/workspace-policies/:action',asyncHandler(async(req,res)=>{
  const {action}=req.params;if(!['options','preview','apply'].includes(action))return res.sendStatus(404);
  const {SSO_SECRET:secret,SSO_APP_ID:app,SSO_DASHBOARD_INTERNAL_URL:internal,SSO_DASHBOARD_URL:dashboard}=env;
  if(!secret||app!=='backups'||!(internal||dashboard))fail('Shared sign-in is not configured',503);
  const b=req.body||{};if(typeof b.code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.code))fail('Workspace authorization required',401);
  const reply=await fetcher(new URL('/internal/sso/redeem',internal||dashboard),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify({app,code:b.code}),redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!reply.ok)fail('Workspace authorization expired',401);
  const identity=await reply.json();if(identity.role!=='admin'||identity.scope!=='schedule-management'||typeof identity.username!=='string')fail('Workspace authorization rejected',403);
  const user=await getUserStore().getByUsername(identity.username);if(!user||!['operator','admin'].includes(user.role))fail('Backups operator access required',403);
  const {sourceId}=b;if(!valid(sourceId))fail('Invalid source');
  const store=getBackupStore(),source=(await getSourceStore().list()).find(s=>s.id===sourceId);
  if(!source||source.type!=='incus')fail('Choose a registered Incus source',409);
  if(!b.expectedSource||source.apiUrl!==b.expectedSource.apiUrl||pin(source.fingerprint)!==pin(b.expectedSource.fingerprint))fail('Source identity changed. Refresh.',409);
  const raw=await getSourceStore().getRaw(sourceId),names=(await incusClientFactory({...source,...decryptSecret(raw.credEnc,getAnvilonixSecret())}).listInstances()).map(i=>i.name).filter(valid).sort();
  const current=await store.getPolicy(sourceId),existing=await Promise.all(names.map(async n=>[n,await store.getSchedule(sourceId,n)]));
  const impactFor=policy=>{const out={create:[],update:[],keep:[],disable:[]};for(const [n,s] of existing){if(s&&s.origin!=='policy')out.keep.push(n);else if(!policy.enabled){if(s&&s.enabled)out.disable.push(n);}else out[s?'update':'create'].push(n);}return out;};
  const cap=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>[k,{count:v.length,names:v.slice(0,LIST_CAP)}]));
  if(action==='options')return res.json({sourceId,sourceName:source.name,current,instanceCount:names.length});
  const input=b.policy||{};
  if(typeof input.enabled!=='boolean'||typeof input.portable!=='boolean'||!['hourly','daily','weekly'].includes(input.kind))fail('Invalid policy settings');
  for(const [k,max]of [['hour',23],['minute',59],['weekday',6],['keepLast',1000],['keepDays',3650]])if(!Number.isInteger(input[k])||input[k]<0||input[k]>max)fail(`Invalid ${k}`);
  if(input.pairIndependentData||input.pairedVolumes||input.destinationMode==='s3')fail('S3-only and paired-data schedules are set per instance, not by a source-wide policy',409);
  if(input.targetId!==null&&(!valid(input.targetId)||!await store.getTarget(input.targetId)))fail('Destination is no longer available',409);
  const policy=parseSchedule({...input,destinationMode:input.targetId?'target':'local'});
  if(policy.destinationMode==='s3')fail('S3-only schedules are set per instance',409);
  const impact=impactFor(policy),revision=hash({current,schedules:existing.map(([n,s])=>[n,s?{origin:s.origin,enabled:s.enabled}:null])});
  if(action==='preview')return res.json({sourceId,sourceName:source.name,current,proposed:policy,revision,instanceCount:names.length,impact:cap(impact)});
  if(b.revision!==revision)fail('The policy or instance schedules changed since review. Review again.',409);
  if(b.confirmName!==source.name)fail('Confirm the exact source name');
  const saved=await store.setPolicy(sourceId,policy);await ensurePolicySchedules(store,sourceId,saved,names,Date.now());
  res.json({ok:true,policy:saved,instanceCount:names.length,impact:cap(impact),username:user.username});
 }));
 router.use((err,req,res,next)=>res.status(err.expose?err.statusCode:502).json({error:err.expose?err.message:'Policy operation unavailable. Refresh and inspect the current policy before retrying.'}));
 return router;
}
