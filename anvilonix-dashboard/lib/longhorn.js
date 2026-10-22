import {readStateBackupSchedule} from './stateBackupSchedule.js';
import https from 'node:https';
import {readFile} from 'node:fs/promises';
const resources=['volumes','backuptargets','recurringjobs','backups'];
const array=v=>Array.isArray(v)?v:[];
const number=v=>Number.isSafeInteger(Number(v))&&Number(v)>=0?Number(v):null;
export function longhornView(raw,checkedAt=new Date().toISOString()){
 const targets=array(raw.backuptargets).map(r=>({name:r.metadata.name,configured:!!r.spec?.backupTargetURL,available:r.status?.available===true}));
 const jobs=array(raw.recurringjobs).map(r=>({name:r.metadata.name,task:r.spec?.task,cron:r.spec?.cron,concurrency:r.spec?.concurrency,retain:r.spec?.retain,groups:array(r.spec?.groups)}));
 const backups=array(raw.backups);
 const volumes=array(raw.volumes).map(r=>{const s=r.spec||{},t=r.status||{},k=t.kubernetesStatus||{},labels=r.metadata.labels||{},target=s.backupTargetName||'default';
  const selected=jobs.filter(j=>labels['recurring-job.longhorn.io/'+j.name]==='enabled'||j.groups.some(g=>labels['recurring-job-group.longhorn.io/'+g]==='enabled'));
  const backup=backups.find(b=>b.metadata.name===t.lastBackup&&b.status?.volumeName===r.metadata.name&&b.status?.backupTargetName===target&&b.status?.state==='Completed'&&!b.status?.error);
  return {name:r.metadata.name,namespace:k.namespace||null,pvc:k.pvcName||null,node:s.nodeID||null,sizeBytes:number(s.size),actualSizeBytes:number(t.actualSize),state:t.state||'unknown',health:t.robustness||'unknown',target,targetAvailable:targets.some(v=>v.name===target&&v.available),lastBackup:t.lastBackup||null,lastBackupAt:t.lastBackupAt||null,coverage:backup?'backup-recorded':t.lastBackup?'unconfirmed':'missing',scheduled:selected.some(j=>['backup','backup-force'].includes(j.task)),jobs:selected.map(j=>j.name)};});
 return {status:'connected',checkedAt,volumes,targets,jobs,backupCount:backups.filter(b=>b.status?.state==='Completed'&&!b.status?.error).length,protectedCount:volumes.filter(v=>v.coverage==='backup-recorded').length,message:'Longhorn backups protect Kubernetes volumes separately from Incus system disks. A completed backup record does not prove restore or application consistency.'};
}
export function createLonghornStatus({namespace,scheduleNamespace,requestJson,clock=Date.now}={}){
 if(!namespace)return async()=>({status:'not-configured',volumes:[],targets:[],jobs:[]});
 if(!/^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(namespace))throw Error('Invalid Longhorn namespace');
 const get=requestJson|| (async path=>{
  const root='/var/run/secrets/kubernetes.io/serviceaccount/',[token,ca]=await Promise.all([readFile(root+'token','utf8'),readFile(root+'ca.crt')]);
  return new Promise((resolve,reject)=>{const req=https.get({hostname:process.env.KUBERNETES_SERVICE_HOST||'kubernetes.default.svc',port:Number(process.env.KUBERNETES_SERVICE_PORT_HTTPS||443),path,ca,headers:{authorization:'Bearer '+token.trim()},timeout:6000},res=>{let n=0;const chunks=[];res.on('data',c=>{n+=c.length;if(n>8*1024*1024)res.destroy(Error('Response too large'));else chunks.push(c);});res.on('error',reject);res.on('end',()=>{try{if(res.statusCode!==200)throw Error('Status unavailable');resolve(JSON.parse(Buffer.concat(chunks)));}catch(e){reject(e);}});});req.on('timeout',()=>req.destroy(Error('Timed out')));req.on('error',reject);});
 });
 return async()=>{try{const pairs=await Promise.all(resources.map(async resource=>{let items=[],cursor='';for(let page=0;page<10;page++){const data=await get(`/apis/longhorn.io/v1beta2/namespaces/${namespace}/${resource}?limit=500`+(cursor?'&continue='+encodeURIComponent(cursor):''));if(!Array.isArray(data.items))throw Error('Invalid inventory');items.push(...data.items);cursor=data.metadata?.continue||'';if(!cursor)return [resource,items];}throw Error('Inventory too large');}));const data=longhornView(Object.fromEntries(pairs),new Date(clock()).toISOString());if(scheduleNamespace){data.stateSchedule=await readStateBackupSchedule(get,scheduleNamespace,clock);for(const v of data.volumes){const a=data.stateSchedule.apps.find(a=>a.volume===v.name&&a.namespace===v.namespace&&a.pvc===v.pvc);if(a)v.applicationSchedule={enabled:data.stateSchedule.enabled,lastSuccess:a.lastSuccess,stale:a.stale};}}return data;}catch{return {status:'unavailable',checkedAt:new Date(clock()).toISOString(),volumes:[],targets:[],jobs:[],message:'Longhorn coverage unavailable. Check the read-only integration; missing telemetry is not an all-clear.'};}};
}
