// Editing of profile devices and advanced config. Only an "editable view" is exposed:
// everything else (CPU/memory, cloud-init, Incus-managed keys, the root disk and device
// types this editor does not know) is preserved untouched and cannot be changed here.
const bad = (message, statusCode = 400) => Object.assign(new Error(message), {statusCode, expose: true});
const TYPES = ['nic', 'disk', 'gpu', 'proxy'];
const HIDDEN_KEY = k => ['limits.cpu', 'limits.memory', 'cloud-init.user-data', 'cloud-init.vendor-data', 'cloud-init.network-config'].includes(k) || k.startsWith('volatile.') || k.startsWith('image.');
const CONFIG_KEY = /^[a-z0-9][a-z0-9._-]{0,127}$/, DEVICE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/, DEVICE_KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const isRoot = d => d?.type === 'disk' && d.path === '/';
const editableDevice = d => TYPES.includes(d?.type) && !isRoot(d);
const sorted = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1));
const same = (a, b) => JSON.stringify(sorted(a || {})) === JSON.stringify(sorted(b || {}));
const pick = (o, keep) => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => keep(k, v)));

export function editableView(raw) {
  if (!raw || typeof raw.name !== 'string') throw bad('Profile unavailable', 503);
  return {name: raw.name, description: raw.description || '', usedByCount: Array.isArray(raw.used_by) ? raw.used_by.length : null,
    config: sorted(pick(raw.config, k => !HIDDEN_KEY(k))), devices: sorted(pick(raw.devices, (n, d) => editableDevice(d)))};
}
export const snapshot = raw => JSON.stringify({d: raw.description || '', c: sorted(raw.config || {}), v: Object.fromEntries(Object.entries(sorted(raw.devices || {})).map(([n, d]) => [n, sorted(d)])), u: [...(raw.used_by || [])].sort()});

function validate(intent, raw) {
  const config = intent?.config, devices = intent?.devices;
  if (!config || typeof config !== 'object' || Array.isArray(config) || !devices || typeof devices !== 'object' || Array.isArray(devices)) throw bad('Config and devices must be JSON objects');
  if (Object.keys(config).length > 200 || Object.keys(devices).length > 100) throw bad('Too many entries');
  for (const [k, v] of Object.entries(config)) {
    if (!CONFIG_KEY.test(k)) throw bad(`Invalid config key: ${k}`);
    if (HIDDEN_KEY(k)) throw bad(`${k} is managed elsewhere and cannot be edited here`);
    if (typeof v !== 'string' || v.length > 4096) throw bad(`Config value for ${k} must be a string of at most 4096 characters`);
  }
  const all = raw.devices || {};
  for (const [name, d] of Object.entries(devices)) {
    if (!DEVICE_NAME.test(name)) throw bad(`Invalid device name: ${name}`);
    if (!d || typeof d !== 'object' || !TYPES.includes(d.type)) throw bad(`Device ${name} needs a type of ${TYPES.join(', ')}`);
    if (all[name] && !editableDevice(all[name])) throw bad(`Device ${name} already exists and cannot be edited here`);
    if (isRoot(d)) throw bad('The root disk cannot be added or changed here');
    for (const [k, v] of Object.entries(d)) if (k !== 'type' && (!DEVICE_KEY.test(k) || typeof v !== 'string' || !v || v.length > 512)) throw bad(`Invalid setting ${k} on device ${name}`);
    const has = k => typeof d[k] === 'string' && d[k] !== '';
    if (d.type === 'disk' && !has('pool') && !has('source')) throw bad(`Disk ${name} needs a pool or source`);
    if (d.type === 'proxy' && (!has('listen') || !has('connect'))) throw bad(`Proxy ${name} needs listen and connect`);
    if (d.type === 'nic' && !has('network') && !has('nictype')) throw bad(`NIC ${name} needs a network or nictype`);
  }
}

export function profileChange(intent, raw) {
  const before = editableView(raw);
  validate(intent, raw);
  const description = intent.description ?? before.description;
  if (typeof description !== 'string' || description.length > 255) throw bad('Description must be at most 255 characters');
  const diff = (a, b) => ({added: Object.keys(b).filter(k => !(k in a)), removed: Object.keys(a).filter(k => !(k in b)), changed: Object.keys(b).filter(k => k in a && !same(typeof a[k] === 'object' ? a[k] : {v: a[k]}, typeof b[k] === 'object' ? b[k] : {v: b[k]}))});
  const changes = {config: diff(before.config, intent.config), devices: diff(before.devices, intent.devices), description: description !== before.description};
  if (!changes.description && ![...Object.values(changes.config), ...Object.values(changes.devices)].some(l => l.length)) throw bad('Nothing changed');
  return {spec: {name: raw.name, description, config: sorted(intent.config), devices: Object.fromEntries(Object.entries(sorted(intent.devices)).map(([n, d]) => [n, sorted(d)])), changes}, before, usedByCount: before.usedByCount};
}

// Body for Control's profile update, which replaces cloud-init, limits and devices from
// what it is given: every untouched value is carried over from the freshly read profile.
export function controlBody(raw, spec) {
  const keep = pick(raw.config, k => HIDDEN_KEY(k) && !k.startsWith('volatile.') && !k.startsWith('image.'));
  const devices = {...pick(raw.devices, (n, d) => !editableDevice(d)), ...spec.devices};
  return {description: spec.description, cpu: keep['limits.cpu'] || '', memory: keep['limits.memory'] || '', cloudInitUserData: keep['cloud-init.user-data'] || '', cloudInitVendorData: keep['cloud-init.vendor-data'] || '', cloudInitNetworkConfig: keep['cloud-init.network-config'] || '',
    config: spec.config, devices: Object.entries(devices).map(([name, {type, ...values}]) => ({name, type, values}))};
}
