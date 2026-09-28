import { buildCreateSpec } from './createInstanceSpec.js';
import { resolveCreateStorage } from './createStorageSelection.js';
import { nicDeviceFor } from './nic.js';

export async function prepareJarvisCreate(client, input, target) {
  const body = { ...input, devices: (input.devices || []).map(device => {
    const values = { ...(device.values || {}) };
    // Only infer the conventional root disk; never turn an extra data disk into root.
    if (device.name === 'root' && device.type === 'disk' && values.pool && !values.path && !values.source) values.path = '/';
    if (device.type === 'disk' && !values.path && !values.source) throw Error(`Disk "${device.name}" needs a path or source. A root disk must use path /. `);
    return { ...device, values };
  }) };
  let spec = buildCreateSpec(body);
  if (body.pool || body.disk || body.devices.some(device => device.type === 'disk' && device.values.path === '/')) {
    const { poolName, rootDeviceName } = await resolveCreateStorage(client, body, target);
    spec = buildCreateSpec(body.pool || body.disk ? { ...body, pool: poolName } : body, { rootDeviceName });
  }
  if (body.network) {
    const network = await client.getNetwork(body.network);
    spec.devices = { ...spec.devices, eth0: nicDeviceFor(network, 'eth0') };
  }
  return spec;
}
