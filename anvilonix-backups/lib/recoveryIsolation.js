import {sizeBytes} from './backupCoverage.js';
const name=v=>typeof v==='string'&&/^[A-Za-z0-9_.-]{1,127}$/.test(v)&&!v.includes('..');
const fail=m=>{throw Object.assign(Error(m),{statusCode:409,recoverySafe:true});};
function inventory(maps){
 const out=new Map();
 for(const map of maps){if(!map||Array.isArray(map)||typeof map!=='object')fail('Complete device inventory is required for isolated recovery');
  for(const [key,d] of Object.entries(map)){if(!name(key)||!d||Array.isArray(d)||typeof d!=='object'||Object.keys(d).some(k=>!name(k))||Object.values(d).some(v=>typeof v!=='string'))fail('Unsupported device inventory for isolated recovery');const row=out.get(key)||{name:key,type:d.type||'unknown',properties:[]};row.type=d.type||row.type;row.properties=[...new Set([...row.properties,...Object.keys(d)])].sort();out.set(key,row);}
 }if(out.size>128)fail('Device inventory exceeds the isolation review limit');return [...out.values()].sort((a,b)=>a.name.localeCompare(b.name));
}
export function backupIsolationSummary(index,config){
 if(!config?.devices||!config?.expanded_devices)return null;
 const devices=inventory([config.expanded_devices,config.devices]),roots=Object.entries(config.expanded_devices).filter(([,d])=>d.type==='disk'&&d.path==='/');
 if(roots.length!==1)return null;
 const snapshots=index.snapshots||[],snapConfigs=index.config?.snapshots||[],volumes=index.config?.dependent_volumes||[];
 if(![snapshots,snapConfigs,volumes].every(Array.isArray))fail('Unsupported backup inventory');
 return {devices,rootDevice:roots[0][0],rootBytes:sizeBytes(roots[0][1].size)||sizeBytes(index.config?.volume?.config?.size),snapshotCount:snapshots.length,snapshotConfigCount:snapConfigs.length,includedVolumeCount:volumes.length};
}
export function recoveryIsolationPlan(metadata,profiles,row){
 const s=metadata.isolation;
 if(row?.status!=='completed'||row.verification!=='sha256-gzip-metadata'||row.coverage?.scope!=='system'||row.coverage.includeSnapshots!==false)fail('Isolated recovery requires a verified, current-only system-disk S3 archive. Create a system-only S3 backup with snapshots excluded.');
 if(!Number.isSafeInteger(row.bytes)||row.bytes<=0||!/^[a-f0-9]{64}$/.test(row.sha256))fail('Archive checksum and length are required for isolated recovery');
 // Incus device overrides do not cover archived snapshot configurations.
 if(!metadata.profilesKnown||!s||!name(s.rootDevice)||!Number.isSafeInteger(s.rootBytes)||s.rootBytes<=0||s.snapshotCount!==0||s.snapshotConfigCount!==0||s.includedVolumeCount!==0)fail('Isolated recovery requires complete current-only metadata without snapshots or included data volumes');
 const current=inventory(profiles.filter(p=>metadata.profiles.includes(p.name)).map(p=>p.devices||{}));const all=new Map(s.devices.map(d=>[d.name,{...d,properties:[...d.properties]}]));
 for(const d of current){const old=all.get(d.name);all.set(d.name,old?{...old,properties:[...new Set([...old.properties,...d.properties])].sort()}:d);}
 const masked=[...all.values()].filter(d=>d.name!==s.rootDevice).sort((a,b)=>a.name.localeCompare(b.name));
 const overrides=masked.flatMap(d=>[`${d.name},type=none`,...d.properties.filter(k=>k!=='type').map(k=>`${d.name},${k}=`)]);
 if(Buffer.byteLength(overrides.join(' '))>8192)fail('Device isolation headers exceed the reviewed size limit');
 return {rootDevice:s.rootDevice,rootBytes:s.rootBytes,maskedDevices:masked.map(d=>({name:d.name,type:d.type})),overrides};
}
export const approvedRecoveryDisks=(jobs,id)=>jobs.filter(j=>j.resourceKind==='recovery-attachment'&&j.rootJobId===id&&j.status==='success').map(j=>j.binding);
export function devicesAreIsolated(live,names,allowed=[]){
 const local=live.devices,expanded=live.expanded_devices;if(!local||!expanded||!Array.isArray(names)||!Array.isArray(allowed)||allowed.length>1)return false;
 const disks=new Map();for(const b of allowed){const d=b?.config;if(!names.includes(b?.device)||!d||Object.keys(d).length!==5||d.type!=='disk'||d.readonly!=='true'||!name(d.pool)||!name(d.source)||typeof d.path!=='string'||!d.path.startsWith('/')||d.path==='/')return false;disks.set(b.device,d);}
 const matches=(n,d)=>{const expected=disks.get(n);return expected&&d&&Object.keys(d).length===5&&Object.entries(expected).every(([k,v])=>d[k]===v);};
 return names.every(n=>disks.has(n)?matches(n,local[n]):local[n]?.type==='none')&&Object.values(expanded).filter(d=>d.type==='disk'&&d.path==='/').length===1&&Object.entries(expanded).every(([n,d])=>d.type==='none'||(d.type==='disk'&&d.path==='/')||matches(n,d))&&[...disks.keys()].every(n=>matches(n,expanded[n]));
}
