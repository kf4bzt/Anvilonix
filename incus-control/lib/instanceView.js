import { instanceIPv4 } from './instanceIPv4.js';
import { instanceCategory } from './instanceCategory.js';
import { parsePoolSizeBytes } from './storagePoolForm.js';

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

// Root device only, not every disk device: an instance can have other disk devices that
// are host bind-mounts, whose "usage" is the HOST filesystem's usage, not this instance's
// own footprint — summing them in would misattribute unrelated host capacity to the
// instance. `root.size` (when the instance has a disk quota set) gives a real total to
// compute a % against; without one there's no ceiling to compare used bytes to. Shared by
// projectInstance (UI) and alertSignals.js (per-instance disk pressure alert) so both read
// the exact same fields the exact same way.
export function instanceDiskUsage(inst) {
  const devices = (inst && (inst.expanded_devices || inst.devices)) || {};
  const used = (inst && inst.state && inst.state.disk && inst.state.disk.root && inst.state.disk.root.usage) || 0;
  const total = parsePoolSizeBytes(devices.root && devices.root.size) || 0;
  return { used, total };
}

// Human-readable image name. Prefer the image's own description; fall back to the
// os/release/variant keys (OCI and some custom images carry no description).
export function instanceImageName(config) {
  if (config['image.description']) return config['image.description'];
  const parts = [config['image.os'], config['image.release'], config['image.variant']].filter(Boolean);
  return parts.join(' ');
}

// Project a (recursion=2) Incus instance into the tile view model.
export function projectInstance(inst, serverName) {
  const config = (inst && inst.config) || {};
  const loc = inst && inst.location;
  const category = instanceCategory(inst);
  const { used: diskUsed, total: diskTotal } = instanceDiskUsage(inst);
  return {
    name: inst.name || '',
    type: inst.type || '',
    status: inst.status || '',
    ipv4: instanceIPv4(inst),
    host: loc && loc !== 'none' ? loc : (serverName || ''),
    createdAt: inst.created_at || '',
    // Incus sets last_used_at when an instance starts, so for a running one it is its uptime start.
    startedAt: inst.status === 'Running' && inst.last_used_at && !String(inst.last_used_at).startsWith('0001-') ? inst.last_used_at : '',
    image: instanceImageName(config),
    category,
    memory: (inst.state && inst.state.memory && inst.state.memory.usage) || 0,
    cpu: (inst.state && inst.state.cpu && inst.state.cpu.usage) || 0,
    diskUsed,
    diskTotal,
    ports: instancePorts(inst),
    nics: Object.entries(inst.expanded_devices || inst.devices || {})
      .filter(([, device]) => device?.type === 'nic')
      .map(([key, device]) => ({ name: device.name || key,
        network: device.network || '', parent: device.parent || '' })),
  };
}
