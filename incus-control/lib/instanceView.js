import { instanceIPv4 } from './instanceIPv4.js';

// 'tcp:0.0.0.0:8080' -> { proto:'tcp', port:'8080' }
function endpointPort(str) {
  const parts = String(str).split(':');
  return { proto: parts[0] || '', port: parts[parts.length - 1] || '' };
}

// Extract host<->container port mappings (with device key) from an instance's proxy devices.
export function instancePorts(inst) {
  const devices = (inst && (inst.expanded_devices || inst.devices)) || {};
  const ports = [];
  for (const [key, dev] of Object.entries(devices)) {
    if (!dev || dev.type !== 'proxy' || !dev.listen || !dev.connect) continue;
    const listen = endpointPort(dev.listen);
    const connect = endpointPort(dev.connect);
    ports.push({ key, host: listen.port, container: connect.port, protocol: listen.proto });
  }
  ports.sort((a, b) => Number(a.host) - Number(b.host));
  return ports;
}

// Project a (recursion=2) Incus instance into the tile view model.
export function projectInstance(inst, serverName) {
  const config = (inst && inst.config) || {};
  const loc = inst && inst.location;
  const category = inst.type === 'virtual-machine'
    ? 'vm'
    : (config['image.type'] === 'oci' ? 'oci' : 'container');
  return {
    name: inst.name || '',
    type: inst.type || '',
    status: inst.status || '',
    ipv4: instanceIPv4(inst),
    host: loc && loc !== 'none' ? loc : (serverName || ''),
    createdAt: inst.created_at || '',
    image: config['image.description'] || '',
    category,
    memory: (inst.state && inst.state.memory && inst.state.memory.usage) || 0,
    cpu: (inst.state && inst.state.cpu && inst.state.cpu.usage) || 0,
    ports: instancePorts(inst),
  };
}
