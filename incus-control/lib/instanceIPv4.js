// Extract the first global IPv4 address from an instance's (recursion=2) state.
export function instanceIPv4(inst) {
  const network = inst && inst.state && inst.state.network;
  if (!network) return '';
  for (const [nic, data] of Object.entries(network)) {
    if (nic === 'lo') continue;
    for (const addr of (data && data.addresses) || []) {
      if (addr.family === 'inet' && addr.scope === 'global') return addr.address;
    }
  }
  return '';
}
