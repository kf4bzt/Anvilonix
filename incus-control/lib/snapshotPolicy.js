import { createHash } from 'node:crypto';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const keys={schedule:'snapshots.schedule',expiry:'snapshots.expiry'};
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
export async function snapshotPolicyOptions(client,name){
  const raw=await client.getInstance(name),uuid=raw?.config?.['volatile.uuid'];
  if(raw?.name!==name||!uuid)fail('Stable instance identity unavailable',503);
  if(!['Running','Stopped'].includes(raw.status))fail('Wait for the instance to be Running or Stopped',409);
  const local=Object.fromEntries(Object.entries(keys).map(([k,v])=>[k,raw.config?.[v]||'']));
  const effective=Object.fromEntries(Object.entries(keys).map(([k,v])=>[k,raw.expanded_config?.[v]??local[k]]));
  const revision=createHash('sha256').update(JSON.stringify(canonical({uuid,status:raw.status,config:raw.config,expanded:raw.expanded_config,profiles:raw.profiles,devices:raw.expanded_devices||raw.devices}))).digest('hex');
  return {instance:{name,uuid,status:raw.status},local,effective,revision,stopped:raw.expanded_config?.['snapshots.schedule.stopped']||'false',pattern:raw.expanded_config?.['snapshots.pattern']||'snap%d',manualExpiry:raw.expanded_config?.['snapshots.expiry.manual']??null,warnings:['Expiry policy applies to future snapshots; retained snapshot expiry dates are unchanged.','Local snapshots share the source storage and do not replace separate backups.','Blank overrides inherit profile settings. Incus executes the schedule; this review does not verify future capacity or application consistency.']};
}
export async function snapshotPolicyPreview(client,name,body={}){
  const view=await snapshotPolicyOptions(client,name),after={};
  for(const key of Object.keys(keys)){
    if(typeof body[key]!=='string'||body[key].length>128)fail('Invalid snapshot '+key);
    after[key]=body[key].trim();
    if(after[key]===view.local[key])continue;
    if(key==='schedule'&&!['','@hourly','@daily','@weekly','@monthly','@yearly'].includes(after[key]))fail('Choose a supported schedule preset, or retain the existing advanced schedule');
    if(key==='expiry'&&after[key]&&!/^[1-9][0-9]{0,3}[dw]$/.test(after[key]))fail('Use an expiry of 1–9999 days or weeks, for example 7d or 4w');
  }
  const changes=Object.keys(keys).filter(k=>after[k]!==view.local[k]).map(field=>({field,before:view.local[field],after:after[field]}));
  if(!changes.length)fail('No snapshot policy changes requested');
  return {...view,after,changes};
}
export async function applySnapshotPolicy(client,name,body={}){
  const review=await snapshotPolicyPreview(client,name,body);
  if(body.confirmName!==name)fail('Confirm the exact instance name');
  if(body.expectedUuid!==review.instance.uuid||body.revision!==review.revision)fail('Instance or profile settings changed; review again',409);
  const config=Object.fromEntries(review.changes.map(c=>[keys[c.field],c.after]));
  await client.patchInstance(name,{config});
  const after=await snapshotPolicyOptions(client,name);
  if(after.instance.uuid!==review.instance.uuid||review.changes.some(c=>after.local[c.field]!==c.after))fail('Snapshot policy completion is unconfirmed; inspect before retrying',409);
  return {ok:true};
}
