// Pure managed-network form logic: schema, config building, validation, cluster plan.
// name/type/description are top-level; rest under config (strings). type immutable.

const SCHEMAS = {
  bridge: { perMember: [], fields: [
    { key: 'ipv4.address', label: 'IPv4 address', type: 'text', default: 'auto', help: 'auto | CIDR (10.0.0.1/24) | none' },
    { key: 'ipv4.nat', label: 'IPv4 NAT', type: 'bool', default: true },
    { key: 'ipv6.address', label: 'IPv6 address', type: 'text', help: 'auto | CIDR | none' },
    { key: 'ipv6.nat', label: 'IPv6 NAT', type: 'bool' },
    { key: 'dns.domain', label: 'DNS domain', type: 'text' },
    { key: 'bridge.mtu', label: 'MTU', type: 'number' },
  ] },
  ovn: { perMember: [], fields: [
    { key: 'network', label: 'Uplink network', type: 'text', required: true, help: 'the parent physical/managed uplink' },
    { key: 'ipv4.address', label: 'IPv4 address', type: 'text', default: 'auto' },
    { key: 'ipv4.nat', label: 'IPv4 NAT', type: 'bool', default: true },
    { key: 'ipv6.address', label: 'IPv6 address', type: 'text' },
    { key: 'ipv6.nat', label: 'IPv6 NAT', type: 'bool' },
    { key: 'dns.domain', label: 'DNS domain', type: 'text' },
  ] },
  macvlan: { perMember: ['parent'], fields: [
    { key: 'parent', label: 'Parent interface', type: 'text', required: true, immutable: true, perMember: true, help: 'physical iface, e.g. ens18' },
    { key: 'mtu', label: 'MTU', type: 'number' },
    { key: 'vlan', label: 'VLAN', type: 'number' },
  ] },
  physical: { perMember: ['parent'], fields: [
    { key: 'parent', label: 'Parent interface', type: 'text', required: true, immutable: true, perMember: true },
    { key: 'ipv4.gateway', label: 'IPv4 gateway', type: 'text' },
    { key: 'ipv6.gateway', label: 'IPv6 gateway', type: 'text' },
    { key: 'mtu', label: 'MTU', type: 'number' },
    { key: 'vlan', label: 'VLAN', type: 'number' },
  ] },
};

export const NETWORK_TYPES = ['bridge', 'ovn', 'macvlan', 'physical'];
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export function networkFormSchema(type) {
  const s = SCHEMAS[type];
  return s ? { type, perMember: s.perMember, fields: s.fields } : null;
}

const coerce = (f, v) => (f.type === 'bool' ? (v ? 'true' : 'false') : String(v));

export function buildNetworkConfig(type, values, opts = {}) {
  const { edit = false, existing = null } = opts;
  const schema = networkFormSchema(type);
  const config = edit && existing ? { ...(existing.config || {}) } : {};
  for (const f of schema.fields) {
    if (edit && f.immutable) continue;
    const v = values[f.key];
    if (v === undefined || v === null || v === '') continue;
    config[f.key] = coerce(f, v);
  }
  const body = { config, description: values.description ?? (existing && existing.description) ?? '' };
  if (!edit) { body.name = values.name; body.type = type; }
  return body;
}

export function validateNetworkForm(type, values, perMember = []) {
  const schema = networkFormSchema(type);
  const errors = [];
  if (!schema) return { ok: false, errors: ['unknown type'] };
  if (!values.name || !NAME_RE.test(values.name)) errors.push('valid name required');
  const has = (o, k) => o && o[k] !== undefined && o[k] !== '';
  for (const f of schema.fields) {
    if (!f.required) continue;
    if (f.perMember && perMember.length) {
      // clustered: the per-member field must be present on every member's row
      if (!perMember.every((m) => has(m.values, f.key))) errors.push(`${f.label} is required on every member`);
    } else if (!has(values, f.key)) {
      errors.push(`${f.label} is required`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function buildNetworkCluster(type, name, sharedValues, perMember = []) {
  const schema = networkFormSchema(type);
  if (!perMember.length) {
    return [{ target: null, body: buildNetworkConfig(type, { name, ...sharedValues }) }];
  }
  const calls = [];
  for (const m of perMember) {
    const cfg = {};
    for (const k of schema.perMember) {
      const v = m.values && m.values[k];
      if (v !== undefined && v !== null && v !== '') cfg[k] = String(v);
    }
    calls.push({ target: m.target, body: { name, type, config: cfg } });
  }
  const finalValues = { ...sharedValues };
  for (const k of schema.perMember) delete finalValues[k];
  calls.push({ target: null, body: buildNetworkConfig(type, { name, ...finalValues }) });
  return calls;
}
