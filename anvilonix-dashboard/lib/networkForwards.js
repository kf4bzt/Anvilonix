import {isIP} from 'node:net';
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode,expose:true});};
const port=v=>{const n=Number(v);return Number.isInteger(n)&&n>=1&&n<=65535&&String(v).trim()===String(n)?String(n):null;};
const text=(v,n=255)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,n):'';
const member=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(v);

// One forward rule as the Dashboard reviews it: listen address + protocol + port.
export function ruleFromInput(b={},{action}){
 const listenAddress=typeof b.listenAddress==='string'?b.listenAddress.trim():'',protocol=b.protocol,listenPort=port(b.listenPort);
 if(!isIP(listenAddress))fail('Enter the IPv4 or IPv6 address Incus should listen on');
 if(!['tcp','udp'].includes(protocol))fail('Choose TCP or UDP');
 if(!listenPort)fail('Enter a listen port between 1 and 65535');
 if(b.target!==undefined&&b.target!==null&&b.target!==''&&!member(b.target))fail('Choose a valid cluster member');
 const rule={listenAddress,protocol,listenPort,target:b.target||null};
 if(action==='remove')return rule;
 const targetAddress=typeof b.targetAddress==='string'?b.targetAddress.trim():'',targetPort=port(b.targetPort);
 if(!isIP(targetAddress))fail('Enter the target IPv4 or IPv6 address');
 if(isIP(targetAddress)!==isIP(listenAddress))fail('Listen and target addresses must be the same IP family');
 if(!targetPort)fail('Enter a target port between 1 and 65535');
 if(b.description!==undefined&&(typeof b.description!=='string'||b.description.length>255||/[\u0000-\u001f\u007f]/.test(b.description)))fail('Description must be at most 255 printable characters');
 return {...rule,targetAddress,targetPort,description:b.description||''};
}
// Bounded projection of Control's normalised forwards.
export function forwardsView(raw){
 if(!Array.isArray(raw)||raw.length>200)fail('Network forward inventory is unavailable or too large',502);
 return raw.map(f=>{
  const ports=Array.isArray(f?.ports)?f.ports:[];if(ports.length>500)fail('Network forward inventory is too large',502);
  return {listenAddress:text(f.listenAddress,64),description:text(f.description),defaultTarget:text(f.defaultTarget,64),location:f.location?text(f.location,63):null,
   ports:ports.map(p=>({protocol:text(p.protocol,8),listenPort:text(p.listenPort,16),targetAddress:text(p.targetAddress,64),targetPort:text(p.targetPort,16),description:text(p.description)}))};
 });
}
const forwardFor=(forwards,rule)=>forwards.find(f=>f.listenAddress===rule.listenAddress&&(f.location||null)===(rule.target||null))||null;
const ruleIn=(forward,rule)=>forward?.ports.find(p=>p.protocol===rule.protocol&&p.listenPort===rule.listenPort)||null;
export const confirmText=rule=>`${rule.listenAddress} ${rule.protocol}/${rule.listenPort}`;
// What the change will do, with the reviewed state of that listen address for a later recheck.
export function forwardPreview({action,rule,forwards,instances=[],clusterEnabled,members=[]}){
 if(clusterEnabled&&rule.target&&!members.some(m=>m.name===rule.target))fail('Choose an online cluster member',409);
 const forward=forwardFor(forwards,rule),existing=ruleIn(forward,rule),warnings=[];
 if(action==='add'&&existing)fail(`${confirmText(rule)} is already forwarded to ${existing.targetAddress}:${existing.targetPort}`,409);
 if(action==='remove'&&!existing)fail('That forward rule no longer exists. Refresh the list.',409);
 const target=action==='add'?rule.targetAddress:existing.targetAddress,owner=instances.find(i=>String(i.ipv4||'').split(/[\s,]+/).includes(target));
 if(!owner)warnings.push(`No instance on this connection currently reports ${target}. Traffic is forwarded to the address regardless of which workload holds it.`);
 if(action==='add'&&!forward)warnings.push(`Incus creates a forward for ${rule.listenAddress}. The address must be usable for listening on this network (for bridges, a host address outside the bridge subnet; for OVN, an uplink address).`);
 if(action==='remove'&&forward.ports.length===1&&!forward.defaultTarget)warnings.push(`This is the last rule on ${rule.listenAddress}, so the whole forward is deleted.`);
 if(clusterEnabled&&!rule.target)warnings.push('No cluster member selected. Bridge forwards on a cluster need a member; OVN forwards do not.');
 warnings.push('Forwards publish the target to anyone who can reach the listen address. Check firewall rules and what the target exposes.');
 return {action,rule,effect:action==='add'?(forward?'append':'create'):(forward.ports.length===1&&!forward.defaultTarget?'delete-forward':'remove-rule'),
  current:existing,targetInstance:owner?text(owner.name,63):null,confirm:confirmText(rule),warnings,state:JSON.stringify(forward)};
}
