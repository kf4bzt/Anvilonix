// Extracts a human-readable CPU vendor/model from a raw `/1.0/resources` response — the
// same call routes/health.js already makes, just reading a field it currently discards.
// Only the first socket is used: a homelab member is virtually always single-socket, and
// showing every socket on a multi-socket box would clutter a placement picker meant for a
// quick "is this the CPU I need" glance, not a full hardware inventory. No I/O here either.
export function normalizeCpuModel(resources = {}) {
  const socket = (resources && resources.cpu && Array.isArray(resources.cpu.sockets) && resources.cpu.sockets[0]) || null;
  if (!socket) return { vendor: '', model: '' };
  return { vendor: socket.vendor || '', model: socket.name || '' };
}
// Pure normalizer for a cluster member + its state (member state may be missing when
// the member is offline). No I/O — unit-tested here, consumed by routes/cluster.js.
// `resources` is optional and separate from `state`: it comes from a per-member
// `/1.0/resources?target=<name>` call, which existing callers (alert evaluation, Fleet
// Overview, Jarvis's list_cluster_members) don't make — they get empty cpuVendor/cpuModel,
// same as before this field existed, rather than an extra Incus API call on every cycle.
export function normalizeMember(member = {}, state = null, version = '', resources = null) {
  const info = (state && state.sysinfo) || {};
  const total = Number(info.total_ram) || 0;
  const free = Number(info.free_ram) || 0;
  const cpuModel = normalizeCpuModel(resources || {});
  return {
    name: member.server_name || member.name || '',
    url: member.url || '',
    status: member.status || 'Unknown',
    available: String(member.status || '').trim().toLowerCase() === 'online',
    roles: Array.isArray(member.roles) ? member.roles : [],
    architecture: member.architecture || '',
    message: member.message || '',
    cpuThreads: Number(info.cpu_threads) || 0,
    cpuVendor: cpuModel.vendor,
    cpuModel: cpuModel.model,
    memoryTotal: total,
    memoryUsed: total ? Math.max(0, total - free) : 0,
    incusVersion: version || '',
  };
}
