import { createHash } from 'node:crypto';
import { mapLimit } from './mapLimit.js';

export const numberOrNull = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export function bytes(value, total = null) {
  if (typeof value === 'number') return numberOrNull(value);
  const s = String(value ?? '').trim();
  if (/^\d+(\.\d+)?%$/.test(s)) return total == null ? null : total * parseFloat(s) / 100;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(B|[KMGTPE]i?B)?$/i);
  if (!m) return null;
  const unit = (m[2] || 'B').toUpperCase();
  const power = unit === 'B' ? 0 : 'KMGTPE'.indexOf(unit[0]) + 1;
  return numberOrNull(Number(m[1]) * (unit.includes('I') ? 1024 : 1000) ** power);
}

export function cpuCount(value) {
  const s = String(value ?? '').trim();
  if (/^[1-9]\d*$/.test(s)) return Number(s);
  if (!s || !/^[0-9,-]+$/.test(s)) return null;
  const ranges = s.split(',').map(part => part.split('-').map(Number));
  if (ranges.some(r => r.length > 2 || r[0] > (r[1] ?? r[0]) || r.some(n => !Number.isSafeInteger(n)))) return null;
  const sorted = ranges.map(r => [r[0], r[1] ?? r[0]]).sort((a,b) => a[0]-b[0]);
  let count = 0, end = -1;
  for (const [a,b] of sorted) { count += Math.max(0, b - Math.max(a, end + 1) + 1); end = Math.max(end, b); }
  return count || null;
}

export function workload(instance, node, scope, sampledAt = new Date().toISOString()) {
  const config = instance.expanded_config || instance.config || {};
  const devices = instance.expanded_devices || instance.devices || {};
  const state = instance.state || {};
  const root = Object.entries(devices).find(([,d]) => d.type === 'disk' && d.path === '/');
  const running = instance.status === 'Running';
  return {
    id: JSON.stringify([scope, instance.project || 'default', instance.name]),
    name: instance.name, project: instance.project || 'default', node: node?.name || instance.location || 'unknown',
    nodeId: node?.id || null, status: instance.status || 'Unknown',
    kind: instance.type === 'virtual-machine' ? 'vm' : config['image.type'] === 'oci' ? 'oci' : 'container',
    cpuLimit: config['limits.cpu'] || null, cpuAllowance: config['limits.cpu.allowance'] || null,
    cpuAllocated: cpuCount(config['limits.cpu']),
    cpuSeconds: running && numberOrNull(state.cpu?.usage) != null ? state.cpu.usage / 1e9 : null,
    memoryLimit: config['limits.memory'] || null,
    memoryAllocated: bytes(config['limits.memory'], node?.memoryTotal),
    memoryUsed: running ? numberOrNull(state.memory?.usage) : null,
    diskAllocated: bytes(root?.[1]?.size),
    diskUsed: root ? numberOrNull(state.disk?.[root[0]]?.usage) : null,
    pool: root?.[1]?.pool || null,
    sampledAt,
  };
}

export function poolVolumes(items, pool, instances = []) {
  return items.flatMap(v => {
    const project = v.project || 'default';
    const instance = ['container', 'virtual-machine'].includes(v.type)
      ? instances.find(i => i.name === v.name && (i.project || 'default') === project && (!v.location || i.location === v.location)) : null;
    const root = Object.entries(instance?.expanded_devices || instance?.devices || {}).find(([, d]) => d.type === 'disk' && d.path === '/');
    const row = {
      name: v.name, project, type: v.type, node: v.location || 'Shared across cluster',
      workload: instance?.name || null,
      used: numberOrNull(v.state?.usage?.used) ?? (root ? numberOrNull(instance?.state?.disk?.[root[0]]?.usage) : null),
      capacity: (v.state?.usage?.total > 0 ? numberOrNull(v.state.usage.total) : null) ?? bytes(v.config?.size) ?? bytes(root?.[1]?.size),
    };
    return [row, ...(v.snapshots || []).map(s => ({
      name: `${v.name}/${s.name}`, project, type: 'snapshot', node: row.node,
      workload: row.workload, used: null, capacity: null,
    }))];
  });
}

export async function collectFleet({ servers, clientFactory }) {
  const groups = await mapLimit(servers, 3, async server => {
    const errors = [];
    const read = async (label, fn) => { try { return await fn(); } catch { errors.push(label); return null; } };
    try {
      const c = await clientFactory(server);
      // Discovery failures must not silently turn a cluster into one standalone node.
      const cluster = await c.getCluster();
      const members = cluster.enabled ? await c.listClusterMembers() : [{ server_name: server.name, status: 'Online' }];
      const scope = cluster.enabled ? createHash('sha256').update(JSON.stringify(members.map(m => m.url || m.server_name).sort())).digest('hex').slice(0,24) : server.id;
      const [instances, pools] = await Promise.all([
        read('Workload inventory unavailable', async () => ({items: await c.listMonitoringInstances(), sampledAt: new Date().toISOString()})),
        read('Storage pool inventory unavailable', () => c.listStoragePools()),
      ]);
      const nodes = await mapLimit(members, 3, async m => {
        const name = m.server_name || m.name;
        const target = cluster.enabled ? name : undefined;
        const r = await read(`${name}: hardware resources unavailable`, () => c.getResources(target));
        return { id: JSON.stringify([scope,name]), name, serverId: server.id, serverName: server.name,
          status: r ? m.status || 'Online' : 'Unavailable',
          cpuTotal: numberOrNull(r?.cpu?.total), memoryTotal: numberOrNull(r?.memory?.total),
          memoryUsed: numberOrNull(r?.memory?.used), cpuPercent: null,
        };
      });
      const storage = [];
      // Remote pools describe shared capacity. Collect once, never once per member.
      for (const pool of pools || []) {
        const shared = ['ceph','cephfs','linstor','truenas','lvmcluster'].includes(pool.driver);
        const targets = shared ? [nodes.find(n => n.status === 'Online') || nodes[0]] : nodes;
        for (const node of targets.filter(Boolean)) {
          const pending = pool.status && pool.status !== 'Created';
          let inventory = null, volumeStatus = pending ? 'Pool is ' + pool.status : 'complete';
          if (!pending) {
            try { inventory = await c.listMonitoringVolumes(pool.name, cluster.enabled ? node.name : undefined); }
            catch {
              try { inventory = await c.listMonitoringVolumes(pool.name, cluster.enabled ? node.name : undefined, 1); volumeStatus = 'Partial inventory: detailed usage and snapshots unavailable'; }
              catch { volumeStatus = 'Volume inventory unavailable'; }
            }
          }
          const r = pending ? null : await read(`${node.name}/${pool.name}: storage usage unavailable`, () => c.storagePoolResources(pool.name, cluster.enabled ? node.name : undefined));
          storage.push({ id: JSON.stringify([scope,shared ? 'shared' : node.name,pool.name]),
            name: pool.name, driver: pool.driver, shared, status: pool.status || 'Created',
            volumeStatus, volumes: poolVolumes((inventory || []).filter(v => shared || !cluster.enabled || v.location === node.name), pool, instances?.items || []), nodeId: shared ? null : node.id,
            node: shared ? 'Shared across cluster' : node.name, serverName: server.name,
            total: numberOrNull(r?.space?.total), used: numberOrNull(r?.space?.used) });
        }
      }
      return { scope, serverId: server.id, serverName: server.name, nodes, storage,
        workloads: (instances?.items || []).map(i => workload(i, cluster.enabled ? nodes.find(n => n.name === i.location) : nodes[0], scope, instances.sampledAt)), errors };
    } catch {
      return { scope: server.id, serverId: server.id, serverName: server.name, nodes: [], storage: [], workloads: [], errors: ['Server or cluster discovery unavailable'] };
    }
  });
  const unique = [...new Map(groups.map(g => [g.scope,g])).values()];
  return { schemaVersion: 1, generatedAt: new Date().toISOString(),
    servers: unique.map(({serverId,serverName,errors}) => ({id:serverId,name:serverName,errors})),
    nodes: unique.flatMap(g => g.nodes), storage: unique.flatMap(g => g.storage), workloads: unique.flatMap(g => g.workloads),
  };
}
