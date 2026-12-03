import {performance} from 'node:perf_hooks';
import {parsePoolSizeBytes} from './storagePoolForm.js';
const fail=message=>{throw Object.assign(new Error(message),{statusCode:409,expose:true});};
const count=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const positive=v=>count(v)>0?v:null;
// eslint-disable-next-line no-control-regex -- reject control characters in Incus-reported text
const text=v=>typeof v==='string'&&v.length>0&&v.length<=128&&!/[\x00-\x1f\x7f]/.test(v);
export function resourceReadings(i,a,b,elapsedMs){
 const first=count(a?.cpu?.usage),last=count(b?.cpu?.usage),cpu=first!==null&&last!==null&&last>=first&&Number.isFinite(elapsedMs)&&elapsedMs>0?{oneCorePercent:(last-first)/(elapsedMs*1e6)*100,sampleMs:elapsedMs}:null;
 const roots=Object.entries(i.expanded_devices||{}).filter(([,v])=>v?.type==='disk'&&v.path==='/'),root=roots.length===1?roots[0]:null,disk=root?(b.disk?.[root[0]]??b.disk?.root):null;
 let configured=null;try{configured=positive(parsePoolSizeBytes(root?.[1]?.size));}catch{/* no configured size to compare against */}
 const network=b.network&&typeof b.network==='object'&&!Array.isArray(b.network)?Object.entries(b.network):null;
 if(network&&network.length>256)fail('Network counter inventory exceeds the supported limit.');
 return {cpu,memory:{usedBytes:count(b.memory?.usage),peakBytes:count(b.memory?.usage_peak),totalBytes:positive(b.memory?.total),swapBytes:count(b.memory?.swap_usage)},rootDisk:{usedBytes:count(disk?.usage),totalBytes:positive(disk?.total),configuredBytes:configured},processes:count(b.processes),network:network?network.filter(([name])=>text(name)).map(([name,v])=>({name,loopback:v?.type==='loopback',receivedBytes:count(v?.counters?.bytes_received),sentBytes:count(v?.counters?.bytes_sent),receivedErrors:count(v?.counters?.errors_received),sentErrors:count(v?.counters?.errors_sent)})):null};
}
export async function instanceReadings(c,name,{sleep=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>performance.now()}={}){
 const before=await c.getInstance(name),uuid=before?.config?.['volatile.uuid'];if(before?.name!==name||!text(uuid))fail('Instance identity is unavailable.');
 const instance={name,uuid,type:before.type,status:before.status,location:before.location||null};
 if(before.status!=='Running')return {instance,checkedAt:new Date().toISOString(),available:false,message:'Live resource readings require a running instance.'};
 let a,b,first,last;try{a=await c.getInstanceState(name);first=now();await sleep(1000);b=await c.getInstanceState(name);last=now();}catch{fail('Incus resource measurements are unavailable. Check the connection and VM guest-agent state.');}
 const after=await c.getInstance(name);
 if(after?.name!==name||after.config?.['volatile.uuid']!==uuid||after.status!=='Running'||after.type!==before.type||(after.location||null)!==(before.location||null)||a?.status!=='Running'||b?.status!=='Running'||(a.started_at&&b.started_at&&a.started_at!==b.started_at))fail('Instance identity, placement or runtime changed while sampling; check again.');
 return {instance,checkedAt:new Date().toISOString(),available:true,...resourceReadings(after,a,b,last-first),warnings:['CPU is an approximate short sample: 100% means one fully used CPU core; multi-core usage can exceed 100%.','Memory, disk and network counters use Incus accounting. Unavailable or invalid values are not treated as zero.','Root-disk usage is not a guest filesystem free-space or integrity check. Network counters are cumulative, per interface, and may reset on restart.','This reads the Incus state API only. It does not execute guest commands or establish application health.']};
}
