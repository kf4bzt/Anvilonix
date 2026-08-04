// Pure: derive a Deployment Template spec from a raw Incus instance object
// (the shape client.getInstance(name) returns). No I/O.
import { instancePorts } from './instanceView.js';

export function instanceToTemplateSpec(inst) {
  const config = (inst && inst.config) || {};
  const devices = (inst && inst.expanded_devices) || {};
  const spec = {
    type: inst.type || '',
    profiles: Array.isArray(inst.profiles) ? inst.profiles : [],
    ports: instancePorts(inst).map(({ host, container, protocol }) => ({ host, container, protocol })),
    start: true,
  };
  if (config['volatile.base_image']) spec.imageFingerprint = config['volatile.base_image'];
  if (config['limits.cpu']) spec.cpu = config['limits.cpu'];
  if (config['limits.memory']) spec.memory = config['limits.memory'];
  const nic = Object.values(devices).find((d) => d && d.type === 'nic' && d.network);
  if (nic) spec.network = nic.network;
  return spec;
}
