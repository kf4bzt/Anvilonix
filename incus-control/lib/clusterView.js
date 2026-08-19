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
// Sums a per-member array of `/1.0/storage-pools/:name/resources?target=<name>` responses
// into one used/total pair — a member's storage % is capacity across ALL its pools, not any
// single pool, matching how the Dashboard already aggregates pools for a standalone server.
// Any pool the fetch failed for (offline member, transient error) comes through as `null`
// and is skipped rather than throwing, same best-effort spirit as cpuModel above.
export function sumMemberStorage(poolSpaces = []) {
  let used = 0;
  let total = 0;
  for (const r of poolSpaces) {
    const s = (r && r.space) || {};
    used += Number(s.used) || 0;
    total += Number(s.total) || 0;
  }
  return { used, total };
}
// Pure normalizer for a cluster member + its state (member state may be missing when
// the member is offline). No I/O — unit-tested here, consumed by routes/cluster.js.
// `resources` is optional and separate from `state`: it comes from a per-member
// `/1.0/resources?target=<name>` call, which existing callers (alert evaluation, Fleet
// Overview, Jarvis's list_cluster_members) don't make — they get empty cpuVendor/cpuModel,
// same as before this field existed, rather than an extra Incus API call on every cycle.
// `storage` is the same kind of optional addition: an already-summed { used, total } from
// sumMemberStorage, absent for the same set of callers that skip the CPU fetch.
export function normalizeMember(member = {}, state = null, version = '', resources = null, storage = null) {
  const info = (state && state.sysinfo) || {};
  const total = Number(info.total_ram) || 0;
  const free = Number(info.free_ram) || 0;
  const cpuModel = normalizeCpuModel(resources || {});
  const st = storage || {};
  return {
    name: member.server_name || member.name || '',
    url: member.url || '',
    status: member.status || 'Unknown',
    available: String(member.status || '').trim().toLowerCase() === 'online',
    roles: Array.isArray(member.roles) ? member.roles : [],
    architecture: member.architecture || '',
    message: member.message || '',
    // Incus's real ClusterMemberSysInfo API field is "logical_cpus" — "cpu_threads" (the
    // original guess here) isn't a field Incus actually returns, which is why this always
    // read 0 in production despite memory (total_ram/free_ram, correctly named) working.
    // Falls back to cpu_threads too, defensively, in case a future/older Incus version ever
    // does use that name.
    cpuThreads: Number(info.logical_cpus ?? info.cpu_threads) || 0,
    cpuVendor: cpuModel.vendor,
    cpuModel: cpuModel.model,
    memoryTotal: total,
    memoryUsed: total ? Math.max(0, total - free) : 0,
    storageTotal: Number(st.total) || 0,
    storageUsed: Number(st.used) || 0,
    incusVersion: version || '',
  };
}
