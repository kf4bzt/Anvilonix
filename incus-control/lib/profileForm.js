// Pure profile device logic: type schemas, device building, validation. Config is handled
// by lib/instanceConfig.js (curated cpu/mem + advanced key/value). No I/O.

const SCHEMAS = {
  nic: { fields: [
    { key: 'network', label: 'Network (managed)', type: 'text', optionsFrom: 'networks', help: 'a managed network name (preferred)' },
    { key: 'nictype', label: 'NIC type', type: 'select', options: ['', 'bridged', 'macvlan', 'physical', 'ovn'], help: 'use instead of network for unmanaged parents' },
    { key: 'parent', label: 'Parent interface', type: 'text', help: 'with nictype (e.g. br0, ens18)' },
    { key: 'name', label: 'Guest interface name', type: 'text', help: 'e.g. eth0' },
    { key: 'ipv4.address', label: 'IPv4 address', type: 'text' },
    { key: 'hwaddr', label: 'MAC address', type: 'text' },
  ] },
  disk: { fields: [
    { key: 'pool', label: 'Storage pool', type: 'text', optionsFrom: 'pools', help: 'for a pool-backed volume / root disk' },
    { key: 'path', label: 'Path', type: 'text', help: '/ for the root disk; a mountpoint for extra disks' },
    { key: 'source', label: 'Source', type: 'text', help: 'host path or volume (for non-root disks)' },
    { key: 'size', label: 'Size', type: 'text', help: 'e.g. 20GiB' },
  ] },
  gpu: { fields: [
    { key: 'gputype', label: 'GPU type', type: 'select', options: ['physical', 'mdev', 'mig'] },
    { key: 'pci', label: 'PCI address', type: 'text' },
    { key: 'id', label: 'Card id', type: 'text' },
    { key: 'vendorid', label: 'Vendor id', type: 'text' },
    { key: 'productid', label: 'Product id', type: 'text' },
  ] },
  proxy: { fields: [
    { key: 'listen', label: 'Listen (host)', type: 'text', help: 'e.g. tcp:0.0.0.0:8080', required: true },
    { key: 'connect', label: 'Connect (instance)', type: 'text', help: 'e.g. tcp:127.0.0.1:80', required: true },
    { key: 'bind', label: 'Bind', type: 'select', options: ['', 'host', 'instance'] },
    { key: 'nat', label: 'NAT', type: 'select', options: ['', 'true', 'false'] },
  ] },
};

export const DEVICE_TYPES = ['nic', 'disk', 'gpu', 'proxy'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const DEV_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function deviceTypeSchema(type) {
  const s = SCHEMAS[type];
  return s ? { type, fields: s.fields } : null;
}

export function buildDevice(type, values = {}) {
  const dev = { type };
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined || v === null || v === '') continue;
    dev[k] = String(v);
  }
  return dev;
}

export function buildDevices(list = []) {
  const map = {};
  for (const d of list) {
    if (!d || !d.name) continue;
    map[d.name] = buildDevice(d.type, d.values || {});
  }
  return map;
}

function deviceRequiredError(d) {
  const v = d.values || {};
  const has = (k) => v[k] !== undefined && v[k] !== '';
  if (d.type === 'disk' && !has('pool') && !has('source')) return `disk "${d.name}" needs a pool or source`;
  if (d.type === 'proxy' && (!has('listen') || !has('connect'))) return `proxy "${d.name}" needs listen and connect`;
  if (d.type === 'nic' && !has('network') && !has('nictype')) return `nic "${d.name}" needs a network or nictype`;
  return null;
}

export function validateProfile({ name, devices = [] } = {}, opts = {}) {
  const errors = [];
  if (!opts.edit && (!name || !NAME_RE.test(name))) errors.push('valid profile name required');
  const seen = new Set();
  for (const d of devices) {
    if (!d.name || !DEV_NAME_RE.test(d.name)) { errors.push('each device needs a valid name'); continue; }
    if (seen.has(d.name)) errors.push(`duplicate device name: ${d.name}`);
    seen.add(d.name);
    if (!d.type) errors.push(`device "${d.name}" needs a type`);
    const req = deviceRequiredError(d);
    if (req) errors.push(req);
  }
  return { ok: errors.length === 0, errors };
}
