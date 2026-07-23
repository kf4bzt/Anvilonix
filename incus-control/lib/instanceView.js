import { instanceIPv4 } from './instanceIPv4.js';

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
  };
}
