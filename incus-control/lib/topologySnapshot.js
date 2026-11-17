import { isIP } from 'node:net';
import { projectInstance } from './instanceView.js';
import { normalizeNetwork } from './health.js';
import { validateTopologyService } from './topologyDeclarations.js';
import { mapLimit } from './mapLimit.js';
import { topologyBackends } from './loadBalancerSpec.js';
import { numberOrNull, cpuCount } from './liveMonitoring.js';

export async function buildTopologySnapshot({ server, clientFactory, loadBalancers = () => [], declarations, includeIdentity = false, includeCapacity = false, timeoutMs = 8000 }) {
  const sources = {};
  const observed = async (key, label, task, fallback, array = false) => {
    let timer;
    try {
      const value = await Promise.race([Promise.resolve().then(task), new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      })]);
      if ((array && !Array.isArray(value)) || value === null || value === undefined) throw new Error('invalid response');
      sources[key] = { status: 'available', label, checkedAt: new Date().toISOString() };
      return value;
    } catch {
      sources[key] = { status: 'unavailable', label, checkedAt: new Date().toISOString(), message: `${label} could not be loaded. Relationships using this source may be incomplete.` };
      return fallback;
    } finally { clearTimeout(timer); }
  };
  const client = await observed('connection', 'Incus client', () => clientFactory(server), {});
  const [rawInstances, rawNetworks, pools, info, cluster, serviceRows, lbRows] = await Promise.all([
    observed('instances', 'Instances and expanded devices', () => client.listInstances(), [], true),
    observed('networks', 'Network definitions', () => client.listNetworks(), [], true),
    observed('pools', 'Storage pools', () => client.listStoragePools(), [], true),
    observed('server', 'Host identity', () => client.serverInfo(), {}),
    observed('cluster', 'Cluster configuration', () => client.getCluster(), {}),
    observed('services', 'Declared services', () => declarations.list(server.id), [], true),
    observed('loadbalancers', 'Saved load balancer configuration', () => loadBalancers(), [], true),
  ]);
  if (sources.cluster.status === 'available' && typeof cluster.enabled !== 'boolean') sources.cluster = { ...sources.cluster, status: 'partial', message: 'Cluster mode is unknown; host placement may be incomplete.' };
  const clusterEnabled = sources.cluster.status === 'available' && typeof cluster.enabled === 'boolean' ? cluster.enabled : null;
  let forwardPartial = false;
  const [members, forwards] = await Promise.all([
    clusterEnabled === true ? observed('members', 'Cluster members', () => client.listClusterMembers(), [], true) : Promise.resolve([]),
    observed('forwards', 'Network forwards', async () => {
      if (sources.networks.status !== 'available') throw new Error('network definitions unavailable');
      const lists = await Promise.all(rawNetworks.filter(network => network?.managed && ['bridge', 'ovn'].includes(network.type)).map(async network => {
        try {
          const rows = await client.listNetworkForwards(network.name);
          if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object')) throw new Error('invalid forwards');
          return rows.flatMap(row => {
            const ports = Array.isArray(row.ports) && row.ports.length ? row.ports : [row];
            return ports.map(port => ({ network: network.name, listenAddress: row.listen_address || row.listenAddress || '',
              listenPort: port.listen_port || port.listenPort || '', protocol: port.protocol || '',
              targetAddress: port.target_address || port.targetAddress || row.config?.target_address || '',
              targetPort: port.target_port || port.targetPort || '' }));
          });
        } catch (error) {
          if ([400, 404, 501].includes(error.statusCode)) return [];
          // Preserve successful networks while explicitly marking incomplete discovery.
          forwardPartial = true;
          return [];
        }
      }));
      return lists.flat();
    }, [], true),
  ]);
  // Some forward endpoints may be unsupported; errors on supported networks are
  // retained as a partial source rather than silently claiming no forwards.
  // Capacity is opt-in (failure simulation only) so the public topology shape is unchanged.
  let hostResources = [];
  if (includeCapacity) {
    const hosts = clusterEnabled === true ? members.map(member => member?.server_name || member?.name).filter(name => typeof name === 'string')
      : clusterEnabled === false ? [typeof info.environment?.server_name === 'string' ? info.environment.server_name : server.name] : [];
    let resourcePartial = false;
    hostResources = await observed('resources', 'Host hardware resources', () => mapLimit(hosts, 3, async name => {
      try {
        const resources = await client.getResources(clusterEnabled === true ? name : undefined);
        return { name, cpuTotal: numberOrNull(resources?.cpu?.total), memoryTotal: numberOrNull(resources?.memory?.total), memoryUsed: numberOrNull(resources?.memory?.used) };
      } catch { resourcePartial = true; return { name, cpuTotal: null, memoryTotal: null, memoryUsed: null }; }
    }), [], true);
    if (!hosts.length && sources.resources.status === 'available') sources.resources = { ...sources.resources, status: 'partial', message: 'Host list is unknown; hardware resources were not read.' };
    if (resourcePartial) sources.resources = { ...sources.resources, status: 'partial', message: 'Hardware resources could not be read for one or more hosts.' };
  }
  if (forwardPartial) sources.forwards = { ...sources.forwards, status: 'partial', message: 'Forward discovery failed on one or more supported networks; other results were preserved.' };
  const instances = rawInstances.filter(instance => instance && typeof instance.name === 'string').map(instance => ({
    ...(includeIdentity ? { uuid: typeof instance.config?.['volatile.uuid'] === 'string' && instance.config['volatile.uuid'].length>0 && instance.config['volatile.uuid'].length<=128 ? instance.config['volatile.uuid'] : null } : {}),
    ...projectInstance(instance, server.name), location: instance.location && instance.location !== 'none' ? instance.location : null,
    storage: Object.entries(instance.expanded_devices || instance.devices || {})
      .filter(([, device]) => device?.type === 'disk' && device.pool)
      .map(([device, value]) => ({ device, pool: String(value.pool), root: value.path === '/' })),
    ...(includeCapacity ? { capacity: instanceCapacity(instance) } : {}),
    addresses: [...new Set(Object.values(instance.state?.network || {}).flatMap(nic => (nic.addresses || [])
      .filter(address => address.scope === 'global' && isIP(address.address)).map(address => address.address)))],
  }));
  const services = [];
  for (const row of serviceRows) {
    const parsed = validateTopologyService(row);
    if (parsed.value && typeof row.id === 'string') services.push({ id: row.id, ...parsed.value, createdAt: row.createdAt, updatedAt: row.updatedAt });
    else sources.services = { ...sources.services, status: 'partial', message: 'Some declared services were invalid and were not loaded.' };
  }
  const validTarget = value => typeof value === 'string' && (isIP(value) || /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(value));
  return {
    schemaVersion: 1, generatedAt: new Date().toISOString(), server: { id: server.id, name: server.name }, sources,
    clusterEnabled, standaloneName: typeof info.environment?.server_name === 'string' ? info.environment.server_name : server.name,
    instances, networks: rawNetworks.filter(network => network?.name).map(network => ({ ...normalizeNetwork(network),
      uplink: network.type === 'ovn' && typeof network.config?.network === 'string' ? network.config.network : '' })),
    pools: pools.filter(pool => pool?.name).map(pool => ({ name: pool.name, driver: pool.driver || '', status: pool.status || 'Unknown' })),
    members: members.filter(member => member?.server_name || member?.name).map(member => ({ name: member.server_name || member.name, status: member.status || 'Unknown',
      ...(includeCapacity ? { roles: Array.isArray(member.roles) ? member.roles.filter(role => typeof role === 'string' && role.length <= 40).slice(0, 16) : null } : {}) })),
    ...(includeCapacity ? { hostResources } : {}),
    loadbalancers: lbRows.filter(lb => lb?.name && lb.serverId === server.id).map(lb => ({ name: lb.name, network: lb.network || '', templateId: lb.templateId || '',
      backends: topologyBackends(lb).map(backend => ({ targets: backend.targets.filter(validTarget) })) })),
    forwards, services,
  };
}

// Bounded allocation facts for capacity modelling: no device properties beyond the
// type and NIC kind, and no configuration values other than CPU and memory limits.
export function instanceCapacity(instance) {
  const config = instance.expanded_config || instance.config || {};
  const devices = Object.values(instance.expanded_devices || instance.devices || {}).filter(device => device && typeof device.type === 'string');
  const memoryLimit = typeof config['limits.memory'] === 'string' && config['limits.memory'].length <= 40 ? config['limits.memory'] : null;
  return {
    memoryLimit,
    memoryUsed: instance.status === 'Running' ? numberOrNull(instance.state?.memory?.usage) : null,
    cpuAllocated: cpuCount(config['limits.cpu']),
    devices: devices.length > 64 ? null : devices.map(device => ({ type: device.type.slice(0, 40), nictype: typeof device.nictype === 'string' ? device.nictype.slice(0, 40) : '' })),
  };
}
