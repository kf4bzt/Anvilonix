import { topologyDependencies } from './topologyGraph.js';

export function alertContextFreshness(context, now = Date.now()) {
  if (context?.status === 'unavailable') return 'unavailable';
  const time = Date.parse(context?.evaluatedAt || ''), completed = Date.parse(context?.completedAt || '');
  if (!Number.isFinite(time) || !Number.isFinite(completed) || completed < time || now - completed < -60000 || now - time < -60000) return 'unknown';
  if (now - time > 180000) return 'stale';
  return context.status === 'available' ? 'recent' : 'partial';
}

export function mapTopologyAlerts(graph, context) {
  const byNode = new Map(), mapped = [], environment = [], unmatched = [];
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const seen = new Set();
  for (const alert of context?.items || []) {
    if (seen.has(alert.key)) continue; seen.add(alert.key);
    let id, note = '';
    if (['server-unreachable','incus-outdated','incus-version-mismatch'].includes(alert.rule) && alert.subject === '') {
      environment.push({ ...alert, note: 'Environment-level signal; it is not assigned to an individual host or asserted to be the root cause.' }); continue;
    }
    if (['member-down','member-memory-pressure'].includes(alert.rule)) id = `host:${encodeURIComponent(alert.subject)}`;
    else if (alert.rule === 'member-storage-pressure') {
      const parts = alert.subject.split('/');
      if (parts.length === 2 && parts.every(Boolean)) { id = `host:${encodeURIComponent(parts[0])}`; note = `Pool ${parts[1]} on this member. This is not treated as a failure of the entire shared pool.`; }
    } else if (alert.rule === 'storage-pressure') id = `pool:${encodeURIComponent(alert.subject)}`;
    else if (['instance-down','instance-disk-pressure'].includes(alert.rule)) id = `inst:${encodeURIComponent(alert.subject)}`;
    const node = nodes.get(id);
    if (!node || node.type === 'unresolved') { unmatched.push({ ...alert, note: 'No exact supported resource mapping in the loaded topology. No match was guessed from the title or message.' }); continue; }
    if (node.type === 'instance' && node.data?.createdAt && alert.lastSeen && Date.parse(node.data.createdAt) > Date.parse(alert.lastSeen)) {
      unmatched.push({ ...alert, note: 'The workload was created after the alert observation; its identity may have changed.' }); continue;
    }
    const record = { ...alert, nodeId: id, nodeName: node.label, note };
    if (!byNode.has(id)) byNode.set(id, []);
    byNode.get(id).push(record); mapped.push(record);
  }
  return { byNode, mapped, environment, unmatched };
}

export function topologyNodeAlertContext(graph, model, nodeId, { includeInferred = false } = {}) {
  const direct = model.byNode.get(nodeId) || [];
  const upstream = [];
  for (const prerequisite of topologyDependencies(graph, nodeId, { includeInferred }).prerequisites) {
    for (const alert of model.byNode.get(prerequisite.id) || []) upstream.push({ ...alert, evidence: prerequisite.kind, steps: prerequisite.depth, path: [...prerequisite.path].reverse() });
  }
  return { direct, upstream };
}
