export const readinessLabels = { ready: 'Ready', installing: 'Installing', starting: 'Service starting', 'setup-failed': 'Installation failed', 'timed-out': 'Check timed out', unavailable: 'Check unavailable', 'not-running': 'Not running', 'manual-check': 'Manual check needed', unverified: 'Not verified' };
export function instancesOf(snapshot) {
  return (snapshot?.fleet?.data || []).flatMap(server => (server.instances || []).map(instance => ({ ...instance, serverId: server.id, serverName: server.name, serverReachable: server.reachable })));
}
export function deploymentFor(snapshot, instance) {
  return (snapshot?.deployments?.data || []).filter(d => d.serverId === instance.serverId && d.instanceName === instance.name && d.status !== 'deleted')
    .sort((a,b) => (b.deployedAt || '').localeCompare(a.deployedAt || ''))[0] || null;
}
export function backupCandidates(snapshot, instance) {
  // Evidence requires a backend-confirmed endpoint + certificate binding.
  return (snapshot?.backups?.data?.resources || []).filter(r => r.instance===instance.name && r.serverId===instance.serverId);
}
export function safeUrl(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; } catch { return null; }
}
export function searchItems(snapshot, templates, query) {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  return [...instancesOf(snapshot).filter(i => `${i.name} ${i.serverName} ${i.host || ''}`.toLowerCase().includes(term)).map(i => ({kind:'instance',item:i})),
    ...templates.filter(t => `${t.name} ${t.category} ${t.description}`.toLowerCase().includes(term)).map(t => ({kind:'template',item:t}))];
}

// Include connection identity: member names can repeat across independent clusters.
export const placementKey = instance => JSON.stringify([instance.serverId, instance.host || null]);
export function placementOptions(instances) {
  return [...new Map(instances.map(i => [placementKey(i), {key:placementKey(i),label:`${i.serverName} / ${i.host || 'Host not reported'}`}])).values()]
    .sort((a,b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
}
export function filterInstances(instances, type = 'all', placement = '') {
  return instances.filter(i => (!placement || placementKey(i) === placement) &&
    (type === 'all' || (type === 'running' ? i.status === 'Running' : type === 'vm' ? i.type === 'virtual-machine' : i.type === 'container')));
}
