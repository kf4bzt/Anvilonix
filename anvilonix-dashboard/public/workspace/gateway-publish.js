// Suggestions only. The Gateway server validates the complete route and binds
// the live instance identity during the existing review/apply workflow.
export function deploymentRouteSuggestion(record, snapshot, dnsZone='') {
  if (!record || !['created','deployed'].includes(record.status) || record.serviceStatus!=='ready') return null;
  const server=snapshot?.fleet?.data?.find(s=>s.id===record.serverId && s.reachable);
  const instance=server?.instances?.find(i=>i.name===record.instanceName && i.status==='Running');
  if (!instance) return null;
  let url;try {url=new URL(record.appUrl);}catch{return null;}
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password) return null;
  const parts=url.hostname.split('.');
  if(parts.length!==4 || parts.some(p=>!/^\d{1,3}$/.test(p) || String(Number(p))!==p || Number(p)>255))return null;
  const [a,b]=parts.map(Number);
  if(!(a===10 || (a===172&&b>=16&&b<=31) || (a===192&&b===168)))return null;
  const port=Number(url.port || (url.protocol==='https:'?443:80));
  if(!Number.isInteger(port)||port<1||port>65535||port===2019)return null;
  const name=record.instanceName;
  const hostname=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name||'') &&
    /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(dnsZone) && dnsZone.includes('.') ? `${name}.${dnsZone}` : '';
  return {hostname,address:url.hostname,port,backendProtocol:url.protocol==='https:'?'https':'http',
    backendTLSName:'',backendTrust:'system',tls:'public',redirectHTTP:true,enabled:true,
    serverId:record.serverId,instanceName:name};
}
export function matchingDeploymentRoute(suggestion,routes=[]) {
  return routes.find(r=>(r.serverId===suggestion.serverId && r.instanceName===suggestion.instanceName) ||
    (r.address===suggestion.address && Number(r.port)===suggestion.port && (r.backendProtocol||'http')===suggestion.backendProtocol));
}
