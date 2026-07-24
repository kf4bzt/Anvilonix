// Build Incus `proxy` devices from create-dialog port mappings.
// Each mapping publishes a host port into the instance:
//   listen on the host (all interfaces), connect to 127.0.0.1 inside the instance.
const MIN_PORT = 1;
const MAX_PORT = 65535;

function toPort(value, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < MIN_PORT || n > MAX_PORT) {
    throw new Error(`invalid ${label} port: ${value}`);
  }
  return n;
}

const isBlank = (v) => v === '' || v === null || v === undefined;

export function proxyDevicesFromPorts(ports) {
  if (!Array.isArray(ports)) return {};
  const devices = {};
  for (const p of ports) {
    if (isBlank(p?.host) && isBlank(p?.container)) continue; // unfilled UI row
    const proto = p?.protocol === 'udp' ? 'udp' : 'tcp';
    const host = toPort(p?.host, 'host');
    const container = toPort(p?.container, 'container');
    const key = `port-${proto}-${host}`;
    if (key in devices) throw new Error(`duplicate host port: ${proto}/${host}`);
    devices[key] = {
      type: 'proxy',
      listen: `${proto}:0.0.0.0:${host}`,
      connect: `${proto}:127.0.0.1:${container}`,
    };
  }
  return devices;
}

// Build one proxy device (with its key) from a single mapping; throws on invalid input.
export function proxyDeviceEntry({ host, container, protocol } = {}) {
  const devices = proxyDevicesFromPorts([{ host, container, protocol }]);
  const keys = Object.keys(devices);
  if (keys.length === 0) throw new Error('host and container ports are required');
  return { key: keys[0], device: devices[keys[0]] };
}
