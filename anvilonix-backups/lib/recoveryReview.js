import {devicesAreIsolated,approvedRecoveryDisks} from './recoveryIsolation.js';
import {createHash} from 'node:crypto';
import {decryptSecret} from './secretBox.js';
export const reviewHash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const pin=v=>String(v||'').replace(/[:\s]/g,'').toLowerCase();
export const publicReview=r=>({at:r.at,username:r.username,note:r.note,observation:r.observation,...(r.check?{check:{kind:r.check.kind,result:r.check.result,scope:r.check.scope,subject:r.check.subject}}:{})});
export async function observeRecovery({job,expectedSource,getSourceStore,getAnvilonixSecret,incusClientFactory,getBackupStore}){
 const unknown={state:'unavailable',status:null,pool:null,node:null,checks:null};
 try{
  const id=job.destinationSourceId||job.sourceId,source=await getSourceStore().get(id);
  if(!source||source.type!=='incus'||!expectedSource||source.apiUrl!==expectedSource.apiUrl||pin(source.fingerprint)!==pin(expectedSource.fingerprint))return unknown;
  const raw=await getSourceStore().getRaw(id),cred=decryptSecret(raw.credEnc,getAnvilonixSecret()),client=incusClientFactory({...source,...cred});
  let live;try{live=await client.getInstance(job.restoreAs);}catch(e){if(e.statusCode===404)return {...unknown,state:'absent'};throw e;}
  const root=Object.values(live.expanded_devices||live.devices||{}).find(d=>d.type==='disk'&&d.path==='/');
  const checks={...(job.isolateDevices?{deviceIsolation:devicesAreIsolated(live,job.maskedDevices,getBackupStore?approvedRecoveryDisks(await getBackupStore().listRestores(),job.id):[])}:{}),uuid:live.config?.['volatile.uuid']===job.id,marker:live.config?.['user.anvilonix.recovery']===job.id,pool:root?.pool===job.pool,node:!job.target||live.location===job.target,stopped:live.status==='Stopped',autostart:live.config?.['boot.autostart']==='false'};
  return {state:Object.values(checks).every(Boolean)?'matches':'changed',status:['Running','Stopped','Frozen','Error'].includes(live.status)?live.status:'Unknown',pool:typeof root?.pool==='string'?root.pool.slice(0,128):null,node:typeof live.location==='string'?live.location.slice(0,128):null,checks};
 }catch{return unknown;}
}

export function parseRecoveryCheck(v,job){
 if(v===undefined)return undefined;
 if(!v||Array.isArray(v)||typeof v!=='object'||Object.keys(v).sort().join(',')!=='kind,result,scope,subject'||!['files','boot','application'].includes(v.kind)||!['passed','failed'].includes(v.result)||!['copy','clone'].includes(v.scope)||typeof v.subject!=='string'||!/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(v.subject)||(v.scope==='copy'?v.subject!==job.restoreAs:v.subject===job.restoreAs||v.subject===job.instance))throw Object.assign(Error('Choose a valid check, result and tested copy or clone'),{statusCode:400,expose:true,recoverySafe:true});
 return {kind:v.kind,result:v.result,scope:v.scope,subject:v.subject};
}
export function recoveryValidationChecks(job){
 const latest=new Map();for(const r of job.reviews||[]){try{const c=parseRecoveryCheck(r.check,job);if(c&&Number.isFinite(Date.parse(r.at)))latest.set(c.kind+'/'+c.scope,{...c,at:r.at,username:r.username});}catch{}}
 return [...latest.values()];
}
