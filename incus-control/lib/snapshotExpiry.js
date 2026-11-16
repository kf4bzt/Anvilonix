import {createHash} from 'node:crypto';
import {normalizeSnapshot} from './snapshot.js';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const hash=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const validName=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
async function collect(client,name,snapshotName){
  if(!validName(name)||!validName(snapshotName))fail('Invalid instance or snapshot name');
  const instance=await client.getInstance(name),uuid=instance?.config?.['volatile.uuid'];
  if(instance?.name!==name||typeof uuid!=='string'||!uuid)fail('Stable instance identity unavailable',503);
  if(!['Running','Stopped'].includes(instance.status))fail('Wait for the instance to be Running or Stopped',409);
  const {snapshot:raw,etag}=await client.getSnapshotWithEtag(name,snapshotName);
  if(!raw||![snapshotName,name+'/'+snapshotName].includes(raw.name)||!Number.isFinite(Date.parse(raw.created_at)))fail('Stable snapshot identity unavailable',409);
  if(typeof etag!=='string'||!etag||etag.length>256||/[\r\n]/.test(etag))fail('Conditional snapshot updates unavailable',503);
  const snapshot={...normalizeSnapshot(raw),name:snapshotName};
  if(snapshot.expiresAt&&!Number.isFinite(Date.parse(snapshot.expiresAt)))fail('Snapshot expiry unavailable',503);
  const final=await client.getInstance(name);
  if(final.config?.['volatile.uuid']!==uuid||final.status!==instance.status)fail('Instance changed while reading snapshot',409);
  const revision=hash({uuid,status:instance.status,snapshot:raw,etag});
  const {expires_at:_expiresAt,...retained}=raw;
  return {raw,etag,retained:hash(retained),view:{instance:{name,uuid,status:instance.status},snapshotName,snapshot,revision,warnings:['Only this snapshot expiry changes. Instance schedule, other snapshots and recovery metadata are preserved.','Incus automatically removes snapshots after their expiry. Keep indefinitely disables automatic expiry, but does not prevent manual deletion or storage loss.','Local snapshots do not replace separate backups.']}};
}
export async function snapshotExpiryOptions(client,name,snapshotName){return (await collect(client,name,snapshotName)).view;}
function expiryValue(value,now){
  if(value===null)return null;
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value)fail('Choose a valid expiry date or Keep indefinitely');
  if(Date.parse(value)<now+60000)fail('Expiry must be at least one minute in the future');
  return value;
}
export async function snapshotExpiryPreview(client,name,body={},now=Date.now()){
  const expiresAt=expiryValue(body?.expiresAt,now),{view}=await collect(client,name,body?.snapshotName);
  if((view.snapshot.expiresAt?Date.parse(view.snapshot.expiresAt):null)===(expiresAt?Date.parse(expiresAt):null))fail('No snapshot expiry change requested');
  return {...view,expiresAt,shortensRetention:expiresAt!==null&&(view.snapshot.expiresAt===null||Date.parse(expiresAt)<Date.parse(view.snapshot.expiresAt))};
}
export async function applySnapshotExpiry(client,name,body={},now=Date.now()){
  const expiresAt=expiryValue(body?.expiresAt,now),current=await collect(client,name,body?.snapshotName),{view}=current;
  if(body.confirmName!==name||body.confirmSnapshot!==view.snapshotName)fail('Confirm the exact instance and snapshot names');
  if(body.expectedUuid!==view.instance.uuid||body.revision!==view.revision)fail('Instance or snapshot changed; review again',409);
  if((view.snapshot.expiresAt?Date.parse(view.snapshot.expiresAt):null)===(expiresAt?Date.parse(expiresAt):null))fail('No snapshot expiry change requested');
  await client.updateSnapshotExpiry(name,view.snapshotName,expiresAt,current.etag);
  const after=await collect(client,name,view.snapshotName);
  if(after.view.instance.uuid!==view.instance.uuid||after.retained!==current.retained||(after.view.snapshot.expiresAt?Date.parse(after.view.snapshot.expiresAt):null)!==(expiresAt?Date.parse(expiresAt):null))fail('Snapshot expiry completion is unconfirmed; inspect before retrying',409);
  return {ok:true,snapshotName:view.snapshotName,expiresAt};
}
