import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
function subnet(value){
  if(typeof value!=='string')return null;const parts=value.split('/');if(parts.length!==2||isIP(parts[0])!==4||!/^\d{1,2}$/.test(parts[1]))return null;
  const prefix=Number(parts[1]);if(prefix<0||prefix>32)return null;const host=parts[0].split('.').reduce((n,v)=>(n*256+Number(v))>>>0,0),mask=prefix===0?0:(0xffffffff<<(32-prefix))>>>0,start=(host&mask)>>>0,end=(start|~mask)>>>0;return {host,start,end};
}
function privateAddress(n){return n>>>24===10||n>>>20===(172*16+1)||n>>>16===(192*256+168);}
export function bridgeSpec(body={}){
  if(typeof body.name!=='string'||!/^[A-Za-z][A-Za-z0-9_-]{0,14}$/.test(body.name))fail('Use a bridge name starting with a letter, up to 15 letters, digits, underscores or hyphens.');
  if(typeof body.description!=='string'||body.description.length>255)fail('Description must be at most 255 characters.');
  if(typeof body.ipv4!=='string'||typeof body.nat!=='boolean'||typeof body.dhcp!=='boolean'||!Number.isInteger(body.mtu)||body.mtu<1280||body.mtu>9000)fail('Choose IPv4, DHCP, NAT and an MTU between 1280 and 9000.');
  const ipv4=body.ipv4.trim(),range=subnet(ipv4);
  if(ipv4!=='none'&&(!range||range.host===range.start||range.host===range.end||!privateAddress(range.start)||!privateAddress(range.end)))fail('Use none or a private IPv4 gateway CIDR with a usable host address (for example 10.20.30.1/24).');
  if(ipv4==='none'&&(body.nat||body.dhcp))fail('IPv4 DHCP and NAT require an IPv4 gateway CIDR.');
  return {name:body.name,description:body.description,ipv4,nat:body.nat,dhcp:body.dhcp,mtu:body.mtu};
}
export async function bridgeContext(client){
  const [networks,cluster]=await Promise.all([client.listNetworks(),client.getCluster()]);
  if(!Array.isArray(networks)||networks.length>1000||typeof cluster?.enabled!=='boolean')fail('Complete network/cluster inventory unavailable',503);
  const seen=new Set();const existing=networks.map(n=>{if(typeof n?.name!=='string'||seen.has(n.name))fail('Network identity unavailable',503);seen.add(n.name);return {name:n.name,ipv4:typeof n.config?.['ipv4.address']==='string'?n.config['ipv4.address']:null};}).sort((a,b)=>a.name.localeCompare(b.name));
  let members=[];
  if(cluster.enabled){const rows=await client.listClusterMembers();if(!Array.isArray(rows)||!rows.length||rows.length>100)fail('Complete cluster membership unavailable',503);members=rows.map(m=>{const name=m.server_name||m.name;if(typeof name!=='string'||!name||m.status!=='Online')fail('All cluster members must be online before creating a bridge',409);return name;}).sort();if(new Set(members).size!==members.length)fail('Ambiguous cluster member identity',503);}
  return {clustered:cluster.enabled,members,existing};
}
export async function bridgePreview(client,body){
  const spec=bridgeSpec(body),context=await bridgeContext(client);
  if(context.existing.some(n=>n.name===spec.name))fail('A network or host interface already uses this name',409);
  const range=subnet(spec.ipv4);
  if(range){const overlaps=context.existing.filter(n=>{const r=subnet(n.ipv4);return r&&range.start<=r.end&&range.end>=r.start;});if(overlaps.length)fail('IPv4 subnet overlaps reported Incus networks: '+overlaps.map(n=>n.name).join(', '),409);}
  const revision=createHash('sha256').update(JSON.stringify({spec,context})).digest('hex');
  return {spec,revision,clustered:context.clustered,members:context.members,config:{'ipv4.address':spec.ipv4,'ipv4.nat':String(spec.nat),'ipv4.dhcp':String(spec.dhcp),'ipv6.address':'none','bridge.mtu':String(spec.mtu)},warnings:['Bridge connectivity is local to each member; cross-host connectivity needs separate routing or OVN.','Overlap checks cover reported Incus subnets only. Review LAN, VPN, Kubernetes and host routes separately.','DHCP/NAT, when selected, start host networking services. No instances or profiles are attached automatically.']};
}
export async function createReviewedBridge(client,body){
  const review=await bridgePreview(client,body);
  if(body.confirmName!==review.spec.name)fail('Confirm the exact bridge name');
  if(body.revision!==review.revision)fail('Network settings or cluster inventory changed; review again',409);
  try{
    for(const target of review.members)await client.createNetwork({name:review.spec.name,type:'bridge',config:{}},target);
    await client.createNetwork({name:review.spec.name,type:'bridge',description:review.spec.description,config:review.config});
  }catch{fail('Bridge creation completion is unconfirmed. Inspect the network and pending member definitions before retrying; no automatic cleanup or retry was performed.',409);}
  const result=await client.getNetwork(review.spec.name);
  if(result?.name!==review.spec.name||result.type!=='bridge'||result.managed!==true||result.status!=='Created')fail('Bridge was submitted but its Created state is unconfirmed. Inspect it before retrying.',409);
  return {ok:true,name:review.spec.name,status:'Created'};
}
