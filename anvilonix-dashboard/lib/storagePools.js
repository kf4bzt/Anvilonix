// Review helpers for native storage-pool creation and growth. Only loop-file or
// Incus-managed pools are supported: a block-device `source` is never accepted because
// creating on it formats the device.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/, SIZE = /^(\d+(?:\.\d+)?)(B|[KMGTP]i?B)?$/;
const UNIT = {B: 1, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, PB: 1e15, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4, PiB: 1024 ** 5};
export const POOL_DRIVERS = ['dir', 'btrfs', 'zfs', 'lvm'];
const bad = (message, statusCode = 400) => Object.assign(new Error(message), {statusCode, expose: true});
export const sizeBytes = v => { const m = typeof v === 'string' && SIZE.exec(v.trim()); return m ? Math.round(Number(m[1]) * UNIT[m[2] || 'B']) : null; };
const size = (v, label) => { if (v === undefined || v === '') return ''; if (sizeBytes(v) === null) throw bad(`${label} must look like 30GiB`); return v.trim(); };

export function createSpec(intent, existingNames) {
  const {name, driver} = intent || {}, description = intent?.description ?? '';
  if (typeof name !== 'string' || !NAME.test(name)) throw bad('Enter a valid pool name');
  if (!POOL_DRIVERS.includes(driver)) throw bad('Choose dir, btrfs, zfs or lvm');
  if (typeof description !== 'string' || description.length > 255) throw bad('Description must be at most 255 characters');
  if (existingNames.includes(name)) throw bad('A storage pool with that name already exists', 409);
  const sz = size(intent.size, 'Size');
  if (driver === 'dir' && sz) throw bad('Directory pools have no loop-file size');
  if (sz && sizeBytes(sz) < 1024 ** 3) throw bad('Loop-file pools must be at least 1GiB');
  return {action: 'create', name, driver, description, size: sz};
}

export function growSpec(intent, raw) {
  const name = intent?.name, newSize = size(intent?.size, 'New size'), source = raw?.config?.source || '';
  if (!newSize) throw bad('Enter the new size');
  if (raw?.name !== name || !POOL_DRIVERS.includes(raw.driver) || raw.driver === 'dir') throw bad('Only btrfs, zfs and lvm loop-file pools can be grown');
  if (raw.status !== 'Created') throw bad('The pool must report Created before it can be changed', 409);
  const current = raw.config?.size;
  if (sizeBytes(current) === null || (source && !/\.img$/.test(source))) throw bad('Only loop-file backed pools can be grown here');
  if (sizeBytes(newSize) <= sizeBytes(current)) throw bad(`Pool size can only grow; it is currently ${current}`);
  return {action: 'grow', name, driver: raw.driver, size: newSize, currentSize: current};
}

// Deletion is destructive: Incus removes loop files and tears down device-backed
// pools. Incus's own used_by must be empty at review and again before the write.
export const deleteState = raw => JSON.stringify({driver: raw.driver, source: raw.config?.source || '', size: raw.config?.size || '', usedBy: [...(raw.used_by || [])].sort()});
export function deleteSpec(intent, raw) {
  if (raw?.name !== intent?.name) throw bad('Storage pool unavailable', 503);
  if (raw.status !== 'Created') throw bad('The pool must report Created before it can be deleted', 409);
  if (!Array.isArray(raw.used_by)) throw bad('Pool references are unavailable; manage this pool in Control', 503);
  if (raw.used_by.length) throw bad(`The pool is still used by ${raw.used_by.length} instance, image, profile or volume reference(s); remove them first`, 409);
  return {action: 'delete', name: raw.name, driver: raw.driver, source: raw.config?.source || '', size: raw.config?.size || ''};
}
