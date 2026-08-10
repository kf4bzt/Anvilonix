// Pure normalizer for a cluster member + its state (member state may be missing when
// the member is offline). No I/O — unit-tested here, consumed by routes/cluster.js.
export function normalizeMember(member = {}, state = null, version = '') {
  const info = (state && state.sysinfo) || {};
  const total = Number(info.total_ram) || 0;
  const free = Number(info.free_ram) || 0;
  return {
    name: member.server_name || member.name || '',
    url: member.url || '',
    status: member.status || 'Unknown',
    available: String(member.status || '').trim().toLowerCase() === 'online',
    roles: Array.isArray(member.roles) ? member.roles : [],
    architecture: member.architecture || '',
    message: member.message || '',
    cpuThreads: Number(info.cpu_threads) || 0,
    memoryTotal: total,
    memoryUsed: total ? Math.max(0, total - free) : 0,
    incusVersion: version || '',
  };
}
