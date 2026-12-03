import {isIP} from 'node:net';
const valid=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v)&&!v.includes('..');
const fail=(message,statusCode=503)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
// eslint-disable-next-line no-control-regex -- strip control characters from operator-supplied text
const safe=v=>typeof v==='string'?v.replace(/[\x00-\x1f]/g,'').slice(0,255):'';
const mac=v=>typeof v==='string'&&/^(?:[a-fA-F0-9]{2}:){5}[a-fA-F0-9]{2}$/.test(v)?v.toLowerCase():null;
const ip=v=>typeof v==='string'&&isIP(v)>0;
const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
export async function networkAddresses(client,name){
 if(!valid(name))fail('Invalid network name.',400);
 const network=await client.getNetwork(name);if(network?.name!==name)fail('Network identity unavailable.');
 const cluster=await client.getCluster();if(typeof cluster?.enabled!=='boolean')fail('Cluster scope unavailable.');
 let members=[{server_name:null,status:'Online'}];
 if(cluster.enabled){members=await client.listClusterMembers();if(!Array.isArray(members)||!members.length||members.length>64||members.some(m=>!valid(m.server_name)||typeof m.status!=='string')||new Set(members.map(m=>m.server_name)).size!==members.length)fail('Complete cluster member inventory unavailable.');}
 let inventory=null;try{const rows=await client.listInstances();if(Array.isArray(rows)&&rows.length<=10000&&rows.every(i=>valid(i?.name)&&object(i.expanded_devices)))inventory=rows;}catch{/* no instance inventory; reported as unavailable below */}
 const attached=[];
 for(const i of inventory||[])for(const [key,d]of Object.entries(i.expanded_devices)){
  if(d?.type!=='nic'||!(d.network===name||d.parent===name&&d.nictype==='bridged'))continue;
  let guestName=d.name||key,state=i.state?.network?.[guestName];const candidates=[d.hwaddr,i.config?.[`volatile.${key}.hwaddr`],state?.hwaddr].map(mac).filter(Boolean),unique=[...new Set(candidates)];
  if(unique.length!==1||mac(state?.hwaddr)!==unique[0])state=null;
  if(unique.length===1&&!state){const matched=Object.entries(i.state?.network||{}).filter(([,n])=>mac(n?.hwaddr)===unique[0]);if(matched.length===1){guestName=matched[0][0];state=matched[0][1];}}
  const addresses=Array.isArray(state?.addresses)?state.addresses.filter(a=>a?.scope==='global'&&ip(a.address)).map(a=>a.address):[];
  if(attached.length>=10000)fail('Attached interface inventory exceeds the supported size.');
  attached.push({instance:i.name,member:valid(i.location)?i.location:null,device:safe(key),guestName:safe(guestName),status:safe(i.status),mac:unique.length===1?unique[0]:null,addresses:[...new Set(addresses)].slice(0,32)});
 }
 const ownersByMac=new Map();for(const a of attached){if(!a.mac)continue;const k=JSON.stringify([cluster.enabled?a.member:null,a.mac]);if(!ownersByMac.has(k))ownersByMac.set(k,[]);ownersByMac.get(k).push(a);}
 let leaseRows=null,excludedLeaseRows=0;const networkRecords=[];
 if(network.managed===true&&network.type==='bridge'&&network.status==='Created')try{const rows=await client.getNetworkLeases(name);if(Array.isArray(rows)&&rows.length<=10000)leaseRows=rows;}catch{/* no lease rows; members report their leases as unavailable */}
 const scoped=new Map(members.map(m=>[m.server_name,[]])),seen=new Set();
 for(const r of leaseRows||[]){
  if(!object(r)||!ip(r.address)){excludedLeaseRows++;continue;}
  const location=cluster.enabled?(r.location||null):null,type=['static','dynamic','gateway','uplink'].includes(r.type)?r.type:'unknown',hwaddr=mac(r.hwaddr),id=JSON.stringify([location,r.address,hwaddr,type]);if(seen.has(id))continue;seen.add(id);
  const record={address:r.address,mac:hwaddr,hostname:safe(r.hostname),type,match:'unmatched',instance:null,device:null};
  if(cluster.enabled&&location===null&&['gateway','uplink'].includes(type)){networkRecords.push(record);continue;}
  if(!scoped.has(location)||cluster.enabled&&location===null){excludedLeaseRows++;continue;}
  const owners=hwaddr?(ownersByMac.get(JSON.stringify([location,hwaddr]))||[]):[];record.match=owners.length===1?'mac-and-network':owners.length>1?'ambiguous':'unmatched';if(owners.length===1){record.instance=owners[0].instance;record.device=owners[0].device;}scoped.get(location).push(record);
 }
 const results=new Array(members.length);let cursor=0;
 async function worker(){for(;;){const n=cursor++;if(n>=members.length)return;const m=members[n],target=m.server_name||undefined,base={member:m.server_name,status:'unavailable',leases:[],invalidRows:0};
  if(m.status!=='Online'){results[n]={...base,message:'Member is not online.'};continue;}
  try{
   const local=await client.getMemberNetwork(name,target);if(local?.name!==name)throw Error('identity');
   const details={type:safe(local.type),managed:local.managed===true,ipv4:safe(local.config?.['ipv4.address']),ipv6:safe(local.config?.['ipv6.address']),dhcp4:safe(local.config?.['ipv4.dhcp']),dhcp6:safe(local.config?.['ipv6.dhcp'])};
   if(local.managed!==true||local.type!=='bridge'){results[n]={...base,...details,status:'unsupported',message:'Incus DHCP leases are available here only for Incus-managed bridges. External DHCP and guest static addresses are not DHCP leases reported by Incus.'};continue;}
   if(local.status!=='Created'){results[n]={...base,...details,message:'Managed bridge is not available on this member.'};continue;}
   if(leaseRows===null){results[n]={...base,...details,message:'Cluster lease inventory is unavailable. A member or Incus API read may have failed.'};continue;}
   results[n]={...base,...details,status:'available',leases:scoped.get(m.server_name)||[],message:'Incus-reported records grouped by member location. A lease is not proof that a guest or service is reachable.'};
  }catch(e){results[n]={...base,message:e.statusCode===404?'Network is not present on this member.':'Member network or lease data could not be read.'};}
 }}
 await Promise.all(Array.from({length:Math.min(3,members.length)},()=>worker()));
 let remaining=10000;for(const r of results){if(r.leases.length>remaining){r.leases=r.leases.slice(0,remaining);r.status='partial';r.message='Lease inventory exceeds the display limit; only part is shown.';}remaining-=r.leases.length;}
 return {name,checkedAt:new Date().toISOString(),clustered:cluster.enabled,networkRecords,excludedLeaseRows,instanceInventoryStatus:inventory?'available':'unavailable',attached,members:results,partial:!inventory||excludedLeaseRows>0||results.some(r=>['partial','unavailable'].includes(r.status)),warnings:['Read-only network evidence. No DHCP, DNS, bridge, NIC or instance settings were changed.','Observed guest addresses and Incus DHCP leases are separate evidence. Static guest addresses and external DHCP may never appear in the lease list.','Instance matching uses a unique MAC address, the selected network and cluster member. Reported hostnames are not used as identity proof.']};
}
