import {monitoringView} from './monitoring.js';
import {protectionView} from './protection.js';
import { appUrl } from './appAccess.js';
// One instance as the workspace shows it. Usage values are what Control measured; a
// missing or malformed value stays null ("not reported"), never zero.
const size=v=>Number.isSafeInteger(v)&&v>=0?v:null;
const when=v=>typeof v==='string'&&v.length<=40&&Number.isFinite(Date.parse(v))?v:null;
export function instanceFields(i){
  return {name:i.name,status:i.status,type:i.type,host:typeof i.host==='string'&&i.host.trim()&&i.host.length<=128?i.host.trim():null,
    ipv4:typeof i.ipv4==='string'&&/^\d{1,3}(\.\d{1,3}){3}$/.test(i.ipv4)?i.ipv4:null,
    memoryUsed:i.status==='Running'&&size(i.memory)?i.memory:null,diskUsed:size(i.diskUsed),diskTotal:size(i.diskTotal)||null,startedAt:when(i.startedAt)};
}
function list(data) { if (!Array.isArray(data)) throw new Error('Invalid upstream list'); return data; }
export async function collect({control,deploy,monitoring,backups,now=Date.now}) {
  async function source(fn) {
    if (!fn) return {status:'unconfigured',checkedAt:new Date(now()).toISOString(),data:null};
    try { return {status:'connected',checkedAt:new Date(now()).toISOString(),data:await fn()}; }
    catch { return {status:'unavailable',checkedAt:new Date(now()).toISOString(),data:null}; }
  }
  let controlServers=[],deployIssue=null;
  const [fleet,alerts,audit,deployment,monitor,backup] = await Promise.all([
    source(() => control.request('/api/servers').then(list).then(async servers => {controlServers=servers;return Promise.all(servers.map(async s => {
      try { const instances = list(await control.request(`/api/servers/${encodeURIComponent(s.id)}/instances`));
        return {id:s.id,name:s.name,reachable:true,total:instances.length,running:instances.filter(i=>i.status==='Running').length,instances:instances.map(instanceFields)};
      } catch { return {id:s.id,name:s.name,reachable:false,total:null,running:null,instances:[]}; }
    }));})),
    source(() => control.request('/api/alerts').then(d=>({active:list(d.active)}))),
    source(() => control.request('/api/operations/audit?limit=20').then(list)),
    source(deploy && (async () => { const [records, servers] = await Promise.all([deploy.request('/api/deployments').then(list),
      // Deploy's server list only fills in names and links, and comes from Control through Deploy's own
      // account: when that fails, keep the deployments and say why, since new deployments fail too.
      deploy.request('/api/servers').then(list).catch(e=>{deployIssue=e.upstreamReason==='control-two-factor'?'control-two-factor':'control-unreachable';return [];})]); return records.slice(0,100).map(r=>({id:r.id,instanceName:r.instanceName,templateName:r.templateName,serverId:r.serverId,serverName:r.serverName || servers.find(s=>s.id===r.serverId)?.name,status:r.status,deployedAt:r.deployedAt,deletedAt:r.deletedAt,username:r.username || r.deployedBy,appUrl:appUrl(r,servers.find(s=>s.id===r.serverId)),instanceStatus:r.instanceStatus,serviceStatus:r.serviceStatus,verification:r.verification?{status:r.verification.status,message:r.verification.message,checkedAt:r.verification.checkedAt}:null})); })),
    source(monitoring && (()=>monitoring.request('/api/snapshot').then(s=>monitoringView(s,now())))),
    source(backups && (()=>backups.request('/api/status').then(s=>{list(s.resources);return s;}))),
  ]);
  if(backup.data)backup.data=protectionView(backup.data,controlServers,fleet.data||[]);
  if (monitor.data?.stale) monitor.status='stale';
  if (deployment.data && deployIssue) deployment.issue=deployIssue;
  return {generatedAt:new Date(now()).toISOString(),fleet,alerts,audit,deployments:deployment,monitoring:monitor,backups:backup};
}
