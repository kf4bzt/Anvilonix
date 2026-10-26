import {Router} from 'express';
import {createHash} from 'node:crypto';
import {asyncHandler} from '../lib/asyncHandler.js';
import {isValidBackupName} from '../lib/backup.js';
import {remoteKey,remoteDir} from '../lib/remoteKey.js';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
// Deletes one LOCAL archive. Off-site (S3/SFTP) copies are never touched.
export function workspaceBackupDeletion({getSourceStore,getBackupStore,getUserStore,storageTarget,log=console.info,env=process.env,fetcher=fetch}) {
 const router=Router();
 router.post('/api/workspace-backup-deletion/:action',asyncHandler(async(req,res)=>{
  const {action}=req.params;if(!['preview','apply'].includes(action))return res.sendStatus(404);
  const {SSO_SECRET:secret,SSO_APP_ID:app,SSO_DASHBOARD_INTERNAL_URL:internal,SSO_DASHBOARD_URL:dashboard}=env;
  if(!secret||app!=='backups'||!(internal||dashboard))fail('Shared sign-in is not configured',503);
  const b=req.body||{};if(typeof b.code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.code))fail('Workspace authorization required',401);
  const reply=await fetcher(new URL('/internal/sso/redeem',internal||dashboard),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify({app,code:b.code}),redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!reply.ok)fail('Workspace authorization expired',401);
  const identity=await reply.json();if(identity.role!=='admin'||identity.scope!=='recovery-management'||typeof identity.username!=='string')fail('Workspace authorization rejected',403);
  const user=await getUserStore().getByUsername(identity.username);if(!user||!['operator','admin'].includes(user.role))fail('Backups operator access required',403);
  const {sourceId,instance,backupName}=b;
  if(!valid(sourceId)||!valid(instance)||!isValidBackupName(backupName))fail('Invalid backup',400);
  const store=getBackupStore(),source=await getSourceStore().get(sourceId);
  if(!source||!b.expectedSource||source.apiUrl!==b.expectedSource.apiUrl||pin(source.fingerprint)!==pin(b.expectedSource.fingerprint))fail('Source identity changed. Refresh.');
  if((await store.listRuns({sourceId,instance,limit:100})).some(r=>['running','queued'].includes(r.status)))fail('A backup run for this resource is active or unconfirmed. Review it first.');
  if((await store.listRestores()).some(r=>['running','queued'].includes(r.status)&&(r.sourceId===sourceId||r.destinationSourceId===sourceId)&&r.instance===instance&&r.backupName===backupName))fail('A recovery is using this backup');
  const key=remoteKey(sourceId,instance,backupName);let file;
  try{file=await storageTarget.stat(key);}catch{fail('Local backup copy not found',404);}
  const others=(await storageTarget.list(remoteDir(sourceId,instance))).filter(k=>k!==key).length;
  const offsite=(await store.listS3Archives()).filter(r=>r.sourceId===sourceId&&r.instance===instance&&r.name===backupName).length;
  const revision=hash({key,size:file.size,mtime:file.mtime,others,offsite}),lastCopy=!others&&!offsite;
  if(action==='preview')return res.json({sourceId,sourceName:source.name,instance,backupName,bytes:file.size,createdAt:file.mtime,otherLocalCopies:others,offsiteRecords:offsite,lastCopy,revision});
  if(b.revision!==revision)fail('The backup or its copies changed since review. Review again.');
  if(b.confirmName!==`${instance}/${backupName}`)fail('Confirm the exact instance/backup name',400);
  if(lastCopy&&b.acknowledgeLastCopy!==true)fail('Acknowledge that this is the only recorded copy',400);
  await storageTarget.remove(key);
  log(JSON.stringify({audit:'backup-deleted',username:user.username,sourceId,instance,backupName,bytes:file.size,lastCopy,requestId:typeof b.requestId==='string'?b.requestId.slice(0,80):null}));
  res.json({ok:true,instance,backupName,lastCopy});
 }));
 router.use((err,req,res,next)=>res.status(err.expose?err.statusCode:502).json({error:err.expose?err.message:'Backup deletion unavailable. Inspect the backup before retrying.'}));
 return router;
}
