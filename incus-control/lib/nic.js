// Build an Incus `nic` device attaching an instance to a network, and parse an instance's nics.

// Attach only to managed networks or (unmanaged) bridges; physical/loopback are not offered.
export function nicDeviceFor(network, ifname) {
  const name = ifname || 'eth0';
  const dev = { type: 'nic', name };
  if (network && network.managed) dev.network = network.name;
  else if (network && network.type === 'bridge') { dev.nictype = 'bridged'; dev.parent = network.name; }
  else throw new Error(`network '${network && network.name}' is not attachable (managed or bridge only)`);
  return dev;
}

export function instanceNics(inst) {
  const own = (inst && inst.devices) || {};
  const all = (inst && (inst.expanded_devices || inst.devices)) || {};
  const nics = [];
  for (const [key, dev] of Object.entries(all)) {
    if (!dev || dev.type !== 'nic') continue;
    nics.push({ key, network: dev.network || dev.parent || '', name: dev.name || key, inherited: !(key in own) });
  }
  return nics;
}
