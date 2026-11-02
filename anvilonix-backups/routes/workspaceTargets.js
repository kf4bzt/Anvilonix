import {Router} from 'express';
import {asyncHandler} from '../lib/asyncHandler.js';
import {encryptSecret,decryptSecret} from '../lib/secretBox.js';
import {s3Storage,s3Identity,validateS3Config} from '../lib/storageTargets/s3.js';
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const CONFIG_KEYS=['endpoint','port','region','bucket','useSSL'];
const publicTarget=(t,use)=>({id:t.id,name:t.name,type:t.type,manageable:t.type==='s3',createdAt:t.createdAt||null,hasCredentials:!!t.secretEnc,config:t.type==='s3'?Object.fromEntries(CONFIG_KEYS.filter(k=>t.config?.[k]!==undefined&&t.config[k]!=='').map(k=>[k,t.config[k]])):{},usage:use});
const cleanConfig=c=>{if(!c||typeof c!=='object')fail('S3 settings are required',400);const out={};for(const k of CONFIG_KEYS)if(c[k]!==undefined&&c[k]!=='')out[k]=k==='port'?Number(c[k]):c[k];return out;};
const reachable=async(storage)=>{let timer;try{await Promise.race([storage.test(),new Promise((_,rej)=>{timer=setTimeout(()=>rej(new Error('timed out after 15 seconds')),15000);})]);}catch(e){fail(`The S3 destination did not accept these settings: ${String(e.code||e.message||'request failed').slice(0,120)}`,400);}finally{clearTimeout(timer);storage.close?.();}};
// Only the three keys the S3 client understands are ever stored, whatever else the request carries.
const pickSecret=sec=>Object.fromEntries(['accessKey','secretKey','sessionToken'].filter(k=>sec[k]!==undefined).map(k=>[k,sec[k]]));
// Manages S3 destinations only. Credentials are write-only: encrypted on receipt, never returned,
// never logged. SFTP targets stay in Backups (host-key handling needs its own review).
export function workspaceTargets({getBackupStore,getUserStore,getAnvilonixSecret,makeS3Storage=s3Storage,log=console.info,env=process.env,fetcher=fetch}) {
 const router=Router();
 router.post('/api/workspace-targets/:action',asyncHandler(async(req,res)=>{
  const {action}=req.params;if(!['list','test','save','delete'].includes(action))return res.sendStatus(404);
  const {SSO_SECRET:secret,SSO_APP_ID:app,SSO_DASHBOARD_INTERNAL_URL:internal,SSO_DASHBOARD_URL:dashboard}=env;
  if(!secret||app!=='backups'||!(internal||dashboard))fail('Shared sign-in is not configured',503);
  const b=req.body||{};if(typeof b.code!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.code))fail('Workspace authorization required',401);
  const reply=await fetcher(new URL('/internal/sso/redeem',internal||dashboard),{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${secret}`},body:JSON.stringify({app,code:b.code}),redirect:'error',signal:AbortSignal.timeout(5000)});
  if(!reply.ok)fail('Workspace authorization expired',401);
  const identity=await reply.json();if(identity.role!=='admin'||identity.scope!=='destination-management'||typeof identity.username!=='string')fail('Workspace authorization rejected',403);
  const user=await getUserStore().getByUsername(identity.username);if(user?.role!=='admin')fail('A local Backups administrator account is required to manage destinations',403);
  if(!getAnvilonixSecret())fail('Destinations are disabled: ANVILONIX_SECRET is not set',501);
  const store=getBackupStore(),targets=await store.listTargets();
  const usage=async id=>({schedules:Object.values(await store.listSchedules()).filter(s=>s.targetId===id).length,archives:[...await store.listS3Archives(),...await store.listS3VolumeArchives(),...await store.listS3DatabaseArchives()].filter(r=>r.targetId===id).length});
  if(action==='list')return res.json({targets:await Promise.all(targets.map(async t=>publicTarget({...t,secretEnc:(await store.getRawTarget(t.id))?.secretEnc},await usage(t.id))))});
  const existing=b.id===undefined?null:(valid(b.id)?await store.getRawTarget(b.id):null);
  if(b.id!==undefined&&!existing)fail('Destination not found',404);
  if(existing&&existing.type!=='s3')fail('Only S3 destinations can be managed here',409);
  if(action==='test'){
   const s=makeS3Storage(existing,decryptSecret(existing.secretEnc,getAnvilonixSecret()));await reachable(s);return res.json({ok:true});
  }
  if(action==='delete'){
   if(!existing)fail('Choose a destination',400);if(b.confirmName!==existing.name)fail('Type the exact destination name to confirm',400);
   try{await store.deleteTarget(existing.id);}catch(e){fail(e.message,409);}
   log(JSON.stringify({audit:'destination-deleted',username:user.username,id:existing.id,name:existing.name}));return res.json({ok:true});
  }
  // save
  const name=typeof b.name==='string'?b.name.trim():'';if(!name||name.length>80||/[\x00-\x1f\x7f]/.test(name))fail('Name must be 1–80 printable characters',400);
  if(targets.some(t=>t.id!==existing?.id&&t.name.toLowerCase()===name.toLowerCase()))fail('A destination with that name already exists');
  const config=cleanConfig(b.config);let sec=null;
  if(b.secret!==undefined){if(!b.secret||typeof b.secret!=='object'||Array.isArray(b.secret))fail('Credentials must be an object',400);sec=pickSecret(b.secret);}
  const candidate={type:'s3',config},probe=sec||{accessKey:'x',secretKey:'x'};
  try{validateS3Config(config,probe);}catch(e){fail(e.message,400);}
  const identityHash=s3Identity(candidate);
  if(targets.some(t=>t.type==='s3'&&t.id!==existing?.id&&s3Identity(t)===identityHash))fail('That endpoint and bucket are already registered as another destination');
  if(!existing&&!sec)fail('Credentials are required for a new destination',400);
  const endpointOf=c=>`${c.endpoint}|${Number(c.port)||(c.useSSL===false?80:443)}|${c.useSSL!==false}`;
  if(existing&&!sec&&endpointOf(existing.config||{})!==endpointOf(config))fail('Changing the endpoint, port or TLS setting needs new credentials so the old ones are never sent to a new server',400);
  const finalSecret=sec||decryptSecret(existing.secretEnc,getAnvilonixSecret());
  if(sec||(existing&&JSON.stringify(cleanConfig(existing.config))!==JSON.stringify(config)))await reachable(makeS3Storage(candidate,finalSecret));
  let saved;
  try{saved=existing?await store.updateTarget(existing.id,{name,config,...(sec?{secretEnc:encryptSecret(sec,getAnvilonixSecret())}:{})}):await store.addTarget({name,type:'s3',config,secretEnc:encryptSecret(sec,getAnvilonixSecret())});}
  catch(e){fail(e.message,409);}
  log(JSON.stringify({audit:existing?'destination-updated':'destination-created',username:user.username,id:saved.id,name,credentialsReplaced:!!sec}));
  res.json({ok:true,target:publicTarget({...saved,secretEnc:true},await usage(saved.id))});
 }));
 router.use((err,req,res,next)=>res.status(err.expose?err.statusCode:502).json({error:err.expose?err.message:'Destination management unavailable. Inspect the destination before retrying.'}));
 return router;
}
