import {isIP} from 'node:net';
const fail=message=>{throw Object.assign(new Error(message),{statusCode:409,expose:true});};
// eslint-disable-next-line no-control-regex -- reject control characters in guest-reported text
const text=v=>typeof v==='string'&&v.length>0&&v.length<=255&&!/[\x00-\x1f\x7f]/.test(v);
const iface=v=>text(v)&&v.length<=64;
const identity=(i,name)=>i?.name===name&&['container','virtual-machine'].includes(i.type)&&i.status==='Running'&&text(i.config?.['volatile.uuid']);
const canonical=v=>JSON.stringify(v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,JSON.parse(canonical(v[k]))])):v??null);
const commands={interfaces:['ip','--json','address','show'],ipv4:['ip','--json','-4','route','show','table','main'],ipv6:['ip','--json','-6','route','show','table','main'],resolver:['cat','/etc/resolv.conf']};
function list(raw,max){const v=JSON.parse(raw);if(!Array.isArray(v)||v.length>max)throw Error();return v;}
function ip(v,family){if(typeof v!=='string'||isIP(v)!==family)throw Error();return v;}
export function parseInterfaces(raw){let total=0;return list(raw,256).map(d=>{
 if(!iface(d.ifname)||!Array.isArray(d.addr_info)||d.addr_info.length>256)throw Error();
 const addresses=d.addr_info.map(a=>{if(++total>2048)throw Error();const family=a.family==='inet'?4:a.family==='inet6'?6:0;if(!family||!Number.isInteger(a.prefixlen)||a.prefixlen<0||a.prefixlen>(family===4?32:128))throw Error();return {family,address:ip(a.local,family),prefixLength:a.prefixlen,scope:text(a.scope)?a.scope:null};});
 return {name:d.ifname,state:text(d.operstate)?d.operstate:null,mac:typeof d.address==='string'&&/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(d.address)?d.address:null,addresses};
});}
function destination(v,family){if(v==='default')return v;if(typeof v!=='string')throw Error();const [address,prefix,...extra]=v.split('/');if(extra.length||isIP(address)!==family||(prefix!==undefined&&(!/^\d+$/.test(prefix)||Number(prefix)>(family===4?32:128))))throw Error();return v;}
export function parseRoutes(raw,family){return list(raw,2048).map(r=>{
 const hop=h=>{if(h.dev!==undefined&&!iface(h.dev))throw Error();if(h.weight!==undefined&&(!Number.isSafeInteger(h.weight)||h.weight<0))throw Error();return {device:h.dev||null,gateway:h.gateway===undefined?null:ip(h.gateway,family),weight:h.weight??null};};
 if(r.metric!==undefined&&(!Number.isSafeInteger(r.metric)||r.metric<0))throw Error();if(r.nexthops!==undefined&&(!Array.isArray(r.nexthops)||r.nexthops.length>64))throw Error();
 return {destination:destination(r.dst,family),type:text(r.type)?r.type:'unicast',...hop(r),metric:r.metric??null,source:r.prefsrc===undefined?null:ip(r.prefsrc,family),nexthops:(r.nexthops||[]).map(hop)};
});}
export function parseResolver(raw){const servers=[],search=[];let ignored=0;for(const line of raw.split('\n')){
 const words=line.replace(/[;#].*$/,'').trim().split(/\s+/);if(!words[0])continue;
 if(words[0]==='nameserver'){if(words.length!==2||!isIP(words[1]))throw Error();servers.push(words[1]);}
 else if(['search','domain'].includes(words[0])){if(words.length<2||words.length>33||words.slice(1).some(v=>v.length>253||!/^([a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?\.)*[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?\.?$/i.test(v)))throw Error();search.splice(0,search.length,...words.slice(1));}
 else ignored++;
 if(servers.length>32)throw Error();
 }return {servers:[...new Set(servers)],search,ignoredDirectives:ignored,stub:servers.some(v=>v.startsWith('127.')||v==='::1')};}
function result(r,parser){if(r?.returnCode!==0||typeof r.stdout!=='string'||r.stdout.length>131072)return {status:'unavailable',message:'Tool missing, command failed or output exceeded the limit.'};try{return {status:'available',data:parser(r.stdout)};}catch{return {status:'unavailable',message:'Tool output was unsupported or incomplete.'};}}
export async function guestNetwork(client,name){
 const before=await client.getInstance(name);if(!identity(before,name))fail('Guest network inspection requires a running container or VM with a stable identity.');
 let linux;try{linux=await client.execNonInteractive(name,['uname','-s']);}catch{fail('Incus guest execution is unavailable. VMs require a responding guest agent.');}
 if(linux?.returnCode!==0||linux.stdout?.trim()!=='Linux')fail('A responding Linux guest is required for network inspection.');
 const sections={};for(const [key,command] of Object.entries(commands)){
 try{const r=await client.execNonInteractive(name,command);sections[key]=result(r,key==='interfaces'?parseInterfaces:key==='resolver'?parseResolver:raw=>parseRoutes(raw,key==='ipv4'?4:6));}
 catch{sections[key]={status:'unavailable',message:'Guest execution did not complete. Check the guest agent and installed tools.'};}
 }
 const after=await client.getInstance(name);
 if(!identity(after,name)||after.type!==before.type||after.config['volatile.uuid']!==before.config['volatile.uuid']||(after.location||null)!==(before.location||null)||canonical(after.expanded_devices)!==canonical(before.expanded_devices))fail('Instance identity, placement, power state or devices changed during inspection; check again.');
 return {instance:{name,type:before.type,uuid:before.config['volatile.uuid'],location:before.location||null},checkedAt:new Date().toISOString(),partial:Object.values(sections).some(v=>v.status!=='available'),...sections,warnings:['Read-only guest measurements taken in sequence. Addresses and routes may change while collecting.','Routes cover the main IPv4 and IPv6 tables only. Policy routing, firewall rules, DNS resolution and connectivity are not tested.','Resolver configuration comes from /etc/resolv.conf. A loopback resolver is a local stub; upstream DNS servers may differ.']};
}
