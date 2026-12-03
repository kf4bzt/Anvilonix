import {parsePoolSizeBytes} from './storagePoolForm.js';
const fail=(message,statusCode=409)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
const count=v=>{if(typeof v==='string'&&/^\d+$/.test(v))v=Number(v);return Number.isSafeInteger(v)&&v>=0?v:null;};
// eslint-disable-next-line no-control-regex -- reject control characters in guest-reported text
const text=v=>typeof v==='string'&&v.length>0&&v.length<=512&&!/[\x00-\x1f]/.test(v);
const identity=(i,name)=>i?.name===name&&i.type==='virtual-machine'&&i.status==='Running'&&text(i.config?.['volatile.uuid']);
const commands={linux:['uname','-s'],blocks:['lsblk','--json','--bytes','--tree','--output','NAME,PATH,TYPE,SIZE,MOUNTPOINTS'],mount:['findmnt','--json','--bytes','--output','SOURCE,FSTYPE,SIZE,USED,AVAIL,TARGET','--target','/']};
function json(result){if(result?.returnCode!==0||typeof result.stdout!=='string'||result.stdout.length>65536)fail('Guest storage tools are unavailable or returned incomplete data. Linux with lsblk and findmnt is required.');try{return JSON.parse(result.stdout);}catch{fail('Guest storage tools returned invalid data.');}}
export function parseGuestStorage(blocks,mount,configuredBytes){
 if(!Array.isArray(blocks?.blockdevices)||!Array.isArray(mount?.filesystems)||mount.filesystems.length!==1)fail('Guest root-storage inventory is incomplete.');
 const fs=mount.filesystems[0],size=count(fs.size),used=count(fs.used),available=count(fs.avail);
 if(fs.target!=='/'||!text(fs.source)||!text(fs.fstype)||size===null||size<=0||used===null||available===null||used>size||available>size||used+available>size)fail('Guest root-filesystem capacity is unavailable.');
 let nodes=0;const roots=[];
 function walk(list,chain=[]){if(!Array.isArray(list)||chain.length>8)fail('Guest block-device layout is unsupported.');for(const d of list){if(++nodes>256||!object(d)||!text(d.path)||!d.path.startsWith('/dev/')||!text(d.type)||count(d.size)===null||(d.mountpoints!==null&&(!Array.isArray(d.mountpoints)||d.mountpoints.some(p=>p!==null&&!text(p)))))fail('Guest block-device inventory is incomplete.');const next=[...chain,d];if(d.mountpoints?.includes('/'))roots.push(next);if(d.children!==undefined)walk(d.children,next);}}
 walk(blocks.blockdevices);
 const filesystem={source:fs.source,type:fs.fstype,sizeBytes:size,usedBytes:used,availableBytes:available},warnings=['Read-only guest-agent measurements. No rescan, partition, LVM, encryption or filesystem resize commands were run.','Filesystem overhead and other partitions account for some capacity differences. Free-space measurements do not establish application health or backup recoverability.'];
 if(roots.length!==1)return {filesystem,layout:[],configuredBytes,status:'manual-review',message:'The root filesystem could not be mapped to one block-device chain. Review the guest storage layout manually.',warnings};
 const chain=roots[0],layout=chain.map(d=>({path:d.path,type:d.type,sizeBytes:count(d.size)})),disk=chain[0],root=chain.at(-1),complex=!['ext2','ext3','ext4','xfs'].includes(fs.fstype)||fs.source.includes('[')||disk.type!=='disk'||chain.length>2||!['part','disk'].includes(root.type)||fs.source.split('[')[0]!==root.path;
 let status='no-large-gap-detected',message='No large unused-capacity gap was detected in this simple layout. Review the measurements; this is not a filesystem integrity check.';
 let unpartitionedBytes=null,filesystemGapBytes=null;
 if(complex){status='manual-review';message='LVM, encryption, RAID, subvolumes or another complex mapping needs a guest-specific review. No resize recommendation is generated.';}
 else if(!Number.isSafeInteger(configuredBytes)||configuredBytes<=0){status='manual-review';message='Configured Incus disk capacity is unavailable for comparison.';}
 else if(count(disk.size)!==configuredBytes){status='disk-size-mismatch';message='The guest disk size differs from the configured Incus root size. Confirm device identity and boot/rescan state before changing partitions.';}
 else{
  const children=disk.children||[];
  if(children.some(d=>d.type!=='part')||children.reduce((n,d)=>n+count(d.size),0)>count(disk.size)||count(root.size)>count(disk.size)||size>count(root.size)){status='manual-review';message='The storage layout or capacity measurements are inconsistent. Inspect the guest before making changes.';}
  else{
   unpartitionedBytes=root===disk?0:Math.max(0,count(disk.size)-children.reduce((n,d)=>n+count(d.size),0));filesystemGapBytes=Math.max(0,count(root.size)-size);
   if(unpartitionedBytes>64*1024**2){status='partition-space-detected';message='The disk has capacity outside the reported partitions. Review partition order and available contiguous space before deciding how to use it.';}
   else if(filesystemGapBytes>Math.max(256*1024**2,count(root.size)*.1)){status='filesystem-space-detected';message='The root block device is substantially larger than its filesystem. Review the guest filesystem and its growth procedure.';}
  }
 }
 return {filesystem,layout,configuredBytes,unpartitionedBytes,filesystemGapBytes,status,message,warnings};
}
export async function guestStorage(client,name){
 const i=await client.getInstance(name);if(!identity(i,name))fail('Guest storage inspection requires a running VM with a stable identity.');
 const roots=Object.values(i.expanded_devices||{}).filter(d=>d?.type==='disk'&&d.path==='/');if(roots.length!==1||typeof roots[0].size!=='string')fail('An explicit Incus root-disk size is required for comparison.');
 const configuredBytes=parsePoolSizeBytes(roots[0].size);if(!Number.isSafeInteger(configuredBytes)||configuredBytes<=0)fail('Configured Incus root-disk size is unavailable.');
 let linux,blocks,mount;try{linux=await client.execNonInteractive(name,commands.linux);if(linux?.returnCode!==0||linux.stdout?.trim()!=='Linux')fail('A responding Linux VM guest agent is required.');blocks=await client.execNonInteractive(name,commands.blocks);mount=await client.execNonInteractive(name,commands.mount);}catch(e){if(e.expose&&e.message==='A responding Linux VM guest agent is required.')throw e;fail('Guest agent or storage tools are unavailable. No storage changes were submitted.');}
 const result=parseGuestStorage(json(blocks),json(mount),configuredBytes),after=await client.getInstance(name);
 if(!identity(after,name)||after.config['volatile.uuid']!==i.config['volatile.uuid']||(after.location||null)!==(i.location||null)||JSON.stringify(after.expanded_devices)!==JSON.stringify(i.expanded_devices))fail('VM identity, placement, power state or disk settings changed during inspection; check again.');
 return {instance:{name,uuid:i.config['volatile.uuid'],status:'Running',location:i.location||null},checkedAt:new Date().toISOString(),...result};
}
