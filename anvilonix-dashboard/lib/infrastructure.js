const text = value => typeof value === 'string' ? value.slice(0, 512) : '';
const number = value => Number.isFinite(value) && value >= 0 ? value : null;
const rows = value => Array.isArray(value) ? value.slice(0, 1000).filter(v => v && typeof v === 'object') : [];
const named = value => rows(value).filter(v => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v.name) && !v.name.includes('..'));
const fields = (config, keys) => Object.fromEntries(keys.filter(k => typeof config?.[k] === 'string').map(k => [k, text(config[k])]));
const configKeys = {
  networks: ['ipv4.address', 'ipv4.nat', 'ipv4.dhcp', 'ipv6.address', 'ipv6.nat', 'ipv6.dhcp', 'bridge.driver', 'network', 'mtu', 'bridge.mtu'],
  'storage-pools': ['size', 'volume.size', 'volume.block.filesystem'],
  profiles: ['limits.cpu', 'limits.memory', 'limits.processes', 'boot.autostart', 'security.nesting', 'security.privileged'],
};
export function resourceDetail(kind, raw) {
  if (!Object.hasOwn(configKeys, kind)) throw new Error('Unknown resource type');
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string') throw new Error('Invalid resource response');
  const result = {name: text(raw.name), description: text(raw.description), config: fields(raw.config, configKeys[kind]), usedByCount: Array.isArray(raw.used_by) ? raw.used_by.length : null};
  if (kind === 'networks') Object.assign(result, {type: text(raw.type), managed: typeof raw.managed === 'boolean' ? raw.managed : null, status: text(raw.status)});
  if (kind === 'storage-pools') Object.assign(result, {driver: text(raw.driver), status: text(raw.status), locations: rows((raw.locations || []).map(name => ({name}))).map(v => text(v.name))});
  if (kind === 'profiles') result.devices = Object.entries(raw.devices || {}).slice(0, 100).map(([name, d]) => ({name: text(name), ...fields(d, ['type', 'network', 'pool', 'size', 'nictype'])}));
  return result;
}
export async function infrastructureInventory(control, serverId, clock = Date.now) {
  const base = `/api/servers/${encodeURIComponent(serverId)}`;
  const results = await Promise.allSettled(['resources', 'cluster'].map(p => control.request(`${base}/${p}`, {timeoutMs: 30000})));
  const resources = results[0].status === 'fulfilled' ? results[0].value : null;
  const cluster = results[1].status === 'fulfilled' ? results[1].value : null;
  const validResources = resources && ['profiles', 'networks', 'pools'].every(k => Array.isArray(resources[k]));
  const validCluster = cluster && typeof cluster.enabled === 'boolean' && (!cluster.enabled || Array.isArray(cluster.members));
  return {
    checkedAt: new Date(clock()).toISOString(),
    resourcesStatus: validResources ? 'connected' : 'unavailable',
    clusterStatus: validCluster ? 'connected' : 'unavailable',
    clusterEnabled: validCluster ? cluster.enabled : null,
    profiles: validResources ? named(resources.profiles).map(v => ({name: text(v.name), description: text(v.description), usedByCount: number(v.usedBy)})) : [],
    networks: validResources ? named(resources.networks).map(v => ({name: text(v.name), type: text(v.type), managed: typeof v.managed === 'boolean' ? v.managed : null, description: text(v.description)})) : [],
    pools: validResources ? named(resources.pools).map(v => ({name: text(v.name), driver: text(v.driver), status: text(v.status), used: number(v.used), total: number(v.total) > 0 ? v.total : null})) : [],
    members: validCluster && cluster.enabled ? named(cluster.members).map(v => ({name: text(v.name), status: text(v.status), architecture: text(v.architecture), roles: Array.isArray(v.roles) ? v.roles.filter(r => typeof r === 'string').map(text).slice(0, 20) : [], cpuThreads: number(v.cpuThreads) > 0 ? v.cpuThreads : null, memoryTotal: number(v.memoryTotal) > 0 ? v.memoryTotal : null, incusVersion: text(v.incusVersion)})) : [],
  };
}
