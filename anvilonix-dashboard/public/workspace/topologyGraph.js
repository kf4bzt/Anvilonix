const encode = value => encodeURIComponent(String(value));
const ranks = { observed: 0, declared: 1, inferred: 2 };
const rankNames = ['observed', 'declared', 'inferred'];

// All edges point from prerequisite to consumer. Presentation associations must
// never be treated as runtime dependencies merely because two nodes are near.
export function buildTopologyGraph(snapshot) {
  const nodes = new Map(), edges = new Map(), warnings = [];
  const addNode = node => { if (!nodes.has(node.id)) nodes.set(node.id, node); return nodes.get(node.id); };
  const resource = (id, type, label, sublabel, data = {}, known = true) => addNode({ id, type, label, sublabel, data, known,
    icon: { host: '🖥️', pool: '💾', network: '🌐', instance: '📦', loadbalancer: '🔷', forward: '🔀', service: '🔗', endpoint: '◉', unresolved: '?' }[type],
    color: { host: 'var(--primary)', pool: 'var(--infrastructure)', network: 'var(--primary)', instance: 'var(--infrastructure)', loadbalancer: 'var(--infrastructure)', forward: 'var(--primary)', service: 'var(--primary)', endpoint: 'var(--muted)', unresolved: 'var(--muted)' }[type] });
  const edge = (source, target, type, kind, label, evidence) => {
    if (source === target || !nodes.has(source) || !nodes.has(target)) return;
    const id = JSON.stringify([source, target, type, kind]);
    if (!edges.has(id)) edges.set(id, { id, source, target, type, kind, label, evidence: [] });
    const record = edges.get(id);
    if (!record.evidence.includes(evidence)) record.evidence.push(evidence);
  };
  const net = name => {
    const id = `net:${encode(name)}`;
    return nodes.get(id) || resource(id, 'network', name, 'Referenced network · details unavailable', { name }, false);
  };
  const pool = name => {
    const id = `pool:${encode(name)}`;
    return nodes.get(id) || resource(id, 'pool', name, 'Referenced pool · details unavailable', { name }, false);
  };
  for (const member of snapshot.members || []) resource(`host:${encode(member.name)}`, 'host', member.name, `Cluster member · ${member.status}`, member);
  if (snapshot.clusterEnabled === false) resource('host:standalone', 'host', snapshot.standaloneName || snapshot.server?.name || 'Standalone host', 'Standalone Incus host', { status: 'Availability not assessed' });
  for (const item of snapshot.pools || []) resource(`pool:${encode(item.name)}`, 'pool', item.name, `${item.driver} · ${item.status}`, item);
  for (const item of snapshot.networks || []) resource(`net:${encode(item.name)}`, 'network', item.name, `${item.type}${item.managed ? ' · managed' : ''}`, item);
  for (const item of snapshot.networks || []) {
    if (item.uplink) edge(net(item.uplink).id, net(item.name).id, 'uplink', 'observed', 'Uplink network', 'Incus OVN network configuration names this uplink.');
  }
  for (const instance of snapshot.instances || []) {
    const id = `inst:${encode(instance.name)}`;
    const node = resource(id, 'instance', instance.name, `${instance.type} · ${instance.status}`, instance);
    node.icon = instance.type === 'virtual-machine' ? '🖥️' : '📦';
    node.color = instance.status === 'Running' ? '#22c55e' : '#64748b';
    let hostId = null;
    if (snapshot.clusterEnabled === false) hostId = 'host:standalone';
    else if (instance.location) {
      hostId = `host:${encode(instance.location)}`;
      if (!nodes.has(hostId)) resource(hostId, 'host', instance.location, 'Reported placement · member health unknown', { name: instance.location }, false);
    }
    if (hostId) edge(hostId, id, 'placement', 'observed', 'Hosted on', snapshot.clusterEnabled === false ? 'Incus confirms this is a standalone server.' : 'Incus instance location identifies the hosting member.');
    else node.placementUnknown = true;
    for (const disk of instance.storage || []) edge(pool(disk.pool).id, id, 'storage', 'observed', 'Uses storage pool', `Expanded disk device ${disk.device}${disk.root ? ' (root)' : ''} names this pool.`);
    for (const nic of instance.nics || []) {
      if (nic.network) edge(net(nic.network).id, id, 'nic', 'observed', 'Network attachment', `Expanded NIC ${nic.name} names this network.`);
      else if (nic.parent) {
        const parentId = `iface:${encode(hostId || id)}:${encode(nic.parent)}`;
        resource(parentId, 'network', nic.parent, 'Host-scoped parent interface · availability unknown', { name: nic.parent, interface: true }, false);
        if (hostId) edge(hostId, parentId, 'interface', 'observed', 'Interface on hosting member', 'Instance placement and its expanded NIC parent identify this host-scoped interface.');
        edge(parentId, id, 'nic', 'observed', 'NIC parent interface', `Expanded NIC ${nic.name} names this parent interface.`);
      }
    }
  }
  const endpoint = (target, network) => resource(`endpoint:${encode(network || '')}:${encode(target)}`, 'endpoint', target, 'Configured target · availability not assessed', { target, network }, false);
  const inferAddress = (target, network, targetNode) => {
    const candidates = (snapshot.instances || []).filter(instance => {
      const match = (instance.addresses || [instance.ipv4]).includes(target);
      const attached = !network || (instance.nics || []).some(nic => nic.network === network);
      return match && attached;
    });
    if (candidates.length === 1) edge(`inst:${encode(candidates[0].name)}`, targetNode.id, 'address-match', 'inferred', 'Target address match', 'One loaded instance in the same named network reports this address. Application reachability has not been verified.');
    else if (candidates.length > 1) warnings.push('A configured target address matches multiple instances; no workload dependency was inferred.');
  };
  for (const lb of snapshot.loadbalancers || []) {
    const id = `lb:${encode(lb.name)}`;
    resource(id, 'loadbalancer', lb.name, `${lb.templateId || 'Load balancer'} · configured`, lb);
    if (lb.network) edge(net(lb.network).id, id, 'lb-network', 'declared', 'Configured network', 'Saved load balancer configuration names this network.');
    const backing = `inst:${encode(lb.name)}`;
    if (nodes.has(backing)) edge(backing, id, 'lb-instance', 'declared', 'Backing instance', 'The saved load balancer record uses this instance name.');
    for (const backend of lb.backends || []) for (const target of backend.targets || []) {
      const instanceId = `inst:${encode(target)}`;
      if (nodes.has(instanceId)) edge(instanceId, id, 'backend', 'declared', 'Configured backend', 'Saved load balancer backend configuration names this instance. Failover and redundancy are not assessed.');
      else {
        const node = endpoint(target, lb.network);
        edge(node.id, id, 'backend', 'declared', 'Configured backend target', 'Saved load balancer configuration names this target; its availability is not verified.');
        inferAddress(target, lb.network, node);
      }
    }
  }
  for (const forward of snapshot.forwards || []) {
    const id = `fwd:${encode(JSON.stringify([forward.network, forward.listenAddress, forward.listenPort, forward.protocol, forward.targetAddress, forward.targetPort]))}`;
    resource(id, 'forward', `${forward.listenAddress || forward.network}:${forward.listenPort || 'all ports'}`, `${forward.protocol || 'forward'} → ${forward.targetPort || 'original port'}`, forward);
    if (forward.network) edge(net(forward.network).id, id, 'forward-network', 'observed', 'Forward network', 'Incus returned this forward on the named network.');
    if (forward.targetAddress) {
      const node = endpoint(forward.targetAddress, forward.network);
      edge(node.id, id, 'forward-target', 'observed', 'Configured target address', 'Incus forward configuration names this address; mapping it to a workload requires inference.');
      inferAddress(forward.targetAddress, forward.network, node);
    }
  }
  for (const service of snapshot.services || []) resource(`service:${service.id}`, 'service', service.label, 'Administrator-declared service', service);
  for (const service of snapshot.services || []) for (const dependency of service.dependsOn) {
    if (!nodes.has(dependency)) resource(dependency, 'unresolved', dependency, 'Declared reference · missing from snapshot', {}, false);
    edge(dependency, `service:${service.id}`, 'service', 'declared', 'Declared service dependency', `Administrator declaration updated ${service.updatedAt || 'at an unknown time'}. No gateway or DNS configuration was changed.`);
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], sources: snapshot.sources || {},
    generatedAt: snapshot.generatedAt, warnings: [...new Set(warnings)] };
}

// Confidence propagates conservatively along paths. Cycles cannot add the
// selected node to its own impact set, and weaker evidence cannot replace a
// stronger path. This is reachability, not an outage or failover prediction.
export function topologyDependencies(graph, selectedId, { includeInferred = false } = {}) {
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const walk = reverse => {
    const results = new Map();
    const queue = [{ id: selectedId, rank: 0, depth: 0, path: [] }];
    while (queue.length) {
      const current = queue.shift();
      for (const edge of graph.edges || []) {
        if (!(edge.kind in ranks)) continue;
        if (!includeInferred && edge.kind === 'inferred') continue;
        if ((reverse ? edge.target : edge.source) !== current.id) continue;
        const id = reverse ? edge.source : edge.target;
        if (id === selectedId || !byId.has(id)) continue;
        const rank = Math.max(current.rank, ranks[edge.kind] ?? 2);
        const depth = current.depth + 1;
        const previous = results.get(id);
        if (previous && (previous.rank < rank || (previous.rank === rank && previous.depth <= depth))) continue;
        const result = { id, rank, depth, kind: rankNames[rank], path: [...current.path, edge], node: byId.get(id) };
        results.set(id, result); queue.push(result);
      }
    }
    return [...results.values()].sort((a, b) => a.rank - b.rank || a.depth - b.depth || a.node.label.localeCompare(b.node.label));
  };
  return { prerequisites: walk(true), dependents: walk(false) };
}
