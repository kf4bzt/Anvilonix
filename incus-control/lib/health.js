export function normalizeHostResources(r) {
  const c = (r && r.cpu) || {};
  const m = (r && r.memory) || {};
  return { cpuThreads: c.total || 0, memoryUsed: m.used || 0, memoryTotal: m.total || 0 };
}

export function normalizeNetwork(n) {
  return { name: n.name || '', type: n.type || '', managed: !!n.managed, description: n.description || '' };
}

export function normalizeProfile(p) {
  return { name: p.name || '', description: p.description || '', usedBy: (p.used_by || []).length };
}

export function normalizePool(p, space) {
  const s = space || {};
  return { name: p.name || '', driver: p.driver || '', status: p.status || 'Unknown', used: s.used || 0, total: s.total || 0 };
}
