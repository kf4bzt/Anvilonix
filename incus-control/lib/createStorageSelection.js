// Resolve the actual root device so a size override preserves profile inheritance.
export async function resolveCreateStorage(client, body, target) {
  if (body.pool !== undefined && (typeof body.pool !== 'string' || !body.pool.trim())) throw new Error('Storage pool must be a non-empty name.');
  const profiles = Array.isArray(body.profiles) && body.profiles.length ? body.profiles : ['default'];
  const devices = {};
  for (const name of profiles) {
    const profile = await client.getProfile(name);
    Object.assign(devices, profile.devices || {});
  }
  for (const device of body.devices || []) {
    devices[device.name] = { type: device.type, ...(device.values || {}) };
  }
  const roots = Object.entries(devices).filter(([, d]) => d.type === 'disk' && d.path === '/');
  if (roots.length > 1) throw new Error('Selected profiles define multiple root disks. Select compatible profiles.');
  const [rootDeviceName, root] = roots[0] || ['root', {}];
  const poolName = body.pool || root.pool;
  if (!poolName) throw new Error('Choose a storage pool or a profile with a root disk.');
  const pool = await client.getStoragePool(poolName, target);
  if (pool.status !== 'Created') throw new Error(`Storage pool "${poolName}" is ${pool.status || 'unavailable'}. Choose a created pool.`);
  return { poolName, rootDeviceName };
}
