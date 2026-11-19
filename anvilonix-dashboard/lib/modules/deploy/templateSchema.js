// Portable template format. Reject unknown fields so imports cannot silently lose intent.
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v, max = 200) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
function check(ok, message) { if (!ok) throw Object.assign(new Error(message), { statusCode: 400 }); }
function keys(value, allowed, label) {
  check(object(value), `${label} must be an object`);
  for (const key of Object.keys(value)) check(allowed.includes(key), `Unsupported ${label} field: ${key}`);
}
export function validateResources(spec) {
  if (spec.cpu !== undefined) check(Number.isInteger(spec.cpu) && spec.cpu >= 1 && spec.cpu <= 256, 'CPU must be an integer from 1 to 256');
  for (const field of ['memory', 'disk']) if (spec[field] !== undefined) check(typeof spec[field] === 'string' && /^[1-9]\d*(?:MiB|GiB|TiB|MB|GB|TB)$/.test(spec[field]), `${field} must be a positive size, e.g. 2GiB`);
  if (spec.start !== undefined) check(typeof spec.start === 'boolean', 'start must be a boolean');
  if (spec.target !== undefined) check(typeof spec.target === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(spec.target), 'Invalid target member');
}
export function validatePorts(ports) {
  check(Array.isArray(ports) && ports.length <= 32, 'ports must be an array with at most 32 mappings');
  const seen = new Set();
  for (const port of ports) {
    keys(port, ['host', 'container', 'protocol'], 'port');
    for (const field of ['host', 'container']) check(Number.isInteger(port[field]) && port[field] >= 1 && port[field] <= 65535, `${field} port must be an integer from 1 to 65535`);
    check(port.protocol === undefined || ['tcp', 'udp'].includes(port.protocol), 'Port protocol must be tcp or udp');
    const key = `${port.protocol || 'tcp'}:${port.host}`;
    check(!seen.has(key), `Duplicate host port: ${key}`);
    seen.add(key);
  }
}
export function validateTemplate(input) {
  keys(input, ['schemaVersion', 'id', 'name', 'description', 'category', 'icon', 'tags', 'difficulty', 'spec', 'ports', 'notes', 'access', 'inputs', 'readiness', 'origin'], 'template');
  check(input.schemaVersion === undefined || input.schemaVersion === 1, 'Unsupported schemaVersion; expected 1');
  check(typeof input.id === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(input.id), 'id must be a lowercase slug starting with a letter');
  for (const field of ['name', 'category']) check(text(input[field]), `${field} is required (maximum 200 characters)`);
  check(text(input.description, 2000), 'description is required (maximum 2000 characters)');
  check(['beginner', 'intermediate', 'advanced'].includes(input.difficulty), 'Invalid difficulty');
  if (input.icon !== undefined) check(text(input.icon, 32), 'Invalid icon');
  if (input.notes !== undefined) check(text(input.notes, 4000), 'Invalid notes');
  check(input.tags === undefined || (Array.isArray(input.tags) && input.tags.length <= 30 && input.tags.every(t => text(t, 64))), 'tags must contain at most 30 short strings');
  if (input.inputs !== undefined) {
    check(Array.isArray(input.inputs) && input.inputs.length <= 10, 'inputs must be an array with at most 10 fields');
    const names = new Set();
    for (const field of input.inputs) {
      keys(field, ['name', 'label', 'type'], 'input');
      check(typeof field.name === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(field.name) && !names.has(field.name), 'Input names must be unique environment names');
      names.add(field.name);
      check(text(field.label) && ['domain', 'email'].includes(field.type), 'Inputs require a label and domain or email type');
    }
  }
  const s = input.spec;
  keys(s, ['image', 'imageSource', 'type', 'profiles', 'cpu', 'memory', 'disk', 'start', 'target', 'cloudInit', 'network', 'pool'], 'spec');
  check(typeof s.image === 'string' && /^(?:images:)?[a-zA-Z0-9][a-zA-Z0-9/_.-]{0,199}$/.test(s.image), 'Invalid Linux image alias');
  check(s.type === undefined || ['container', 'virtual-machine'].includes(s.type), 'Invalid instance type');
  // A golden image published on one connection: spec.image is its local alias there.
  check(s.imageSource === undefined || s.imageSource === 'local', 'imageSource must be local when set');
  if (s.imageSource === 'local') {
    check(/^[a-z0-9][a-z0-9._-]{0,62}$/.test(s.image), 'Invalid local image name');
    keys(input.origin, ['serverId', 'instance', 'fingerprint', 'publishedAt'], 'origin');
    check(typeof input.origin.serverId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(input.origin.serverId), 'origin.serverId is required for a local image');
    check(text(input.origin.instance, 63), 'origin.instance is required for a local image');
    check(input.origin.fingerprint === undefined || /^[a-f0-9]{64}$/.test(input.origin.fingerprint), 'Invalid origin.fingerprint');
    check(input.origin.publishedAt === undefined || (typeof input.origin.publishedAt === 'string' && Number.isFinite(Date.parse(input.origin.publishedAt))), 'Invalid origin.publishedAt');
  } else check(input.origin === undefined, 'origin is only used with a local image');
  if (s.type === 'virtual-machine') check(!(input.ports?.length), 'VM templates cannot use container proxy ports; use the guest IP instead');
  check(s.profiles === undefined || (Array.isArray(s.profiles) && s.profiles.length > 0 && s.profiles.every(p => text(p, 100))), 'profiles must be a nonempty array of names');
  for (const field of ['network', 'pool']) if (s[field] !== undefined) check(text(s[field], 100), `Invalid ${field}`);
  validateResources(s);
  if (s.cloudInit !== undefined) {
    keys(s.cloudInit, ['user-data', 'vendor-data', 'network-config'], 'cloudInit');
    for (const value of Object.values(s.cloudInit)) check(typeof value === 'string' && value.length <= 180000, 'cloud-init values must be strings up to 180000 characters');
  }
  validatePorts(input.ports || []);
  if (input.access !== undefined) {
    keys(input.access, ['scheme', 'containerPort', 'path', 'target', 'hostnameInput'], 'access');
    check(['http', 'https'].includes(input.access.scheme), 'App access scheme must be http or https');
    check(Number.isInteger(input.access.containerPort) && input.access.containerPort >= 1 && input.access.containerPort <= 65535, 'App access requires a valid containerPort');
    const path = input.access.path || '/';
    check(typeof path === 'string' && path.length <= 1000 && path.startsWith('/') && !path.startsWith('//') && !/[\\\s]/.test(path), 'App access path must be a local URL path, e.g. /');
    check(input.access.target === undefined || input.access.target === 'instance', 'Access target must be instance when set');
    if (input.access.hostnameInput !== undefined) check(input.access.target === 'instance' && input.inputs?.some(f => f.name === input.access.hostnameInput && f.type === 'domain'), 'Access hostnameInput must reference a domain input');
    if (input.access.target === 'instance') check(s.type === 'virtual-machine', 'Instance access requires a VM template');
    else check((input.ports || []).some(p => p.container === input.access.containerPort && (p.protocol || 'tcp') === 'tcp'), 'App access requires a matching TCP port mapping');
  }
  if (input.readiness !== undefined) {
    check(!!input.access, 'HTTP readiness requires app access');
    keys(input.readiness, ['path', 'statuses'], 'readiness');
    const path = input.readiness.path;
    check(typeof path === 'string' && path.length <= 1000 && path.startsWith('/') && !path.startsWith('//') && !/[\\\s\x00-\x1f\x7f]/.test(path), 'Readiness requires a local URL path');
    check(Array.isArray(input.readiness.statuses) && input.readiness.statuses.length > 0 && input.readiness.statuses.length <= 32 && input.readiness.statuses.every(s => Number.isInteger(s) && s >= 200 && s <= 399), 'Readiness statuses must contain HTTP success or redirect codes');
  }
  return { ...structuredClone(input), schemaVersion: 1 };
}
export function buildDeploySpec(template, name, overrides = {}, parameters = {}) {
  check(typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9-]{0,62}$/.test(name), 'Invalid instance name; use a letter followed by letters, numbers or hyphens (maximum 63 characters)');
  keys(overrides, ['cpu', 'memory', 'disk', 'start', 'target', 'ports'], 'override');
  validateResources(overrides);
  if (overrides.ports !== undefined) validatePorts(overrides.ports);
  const s = validateTemplate(template).spec;
  keys(parameters, (template.inputs || []).map(f => f.name), 'parameters');
  const values = {};
  for (const field of template.inputs || []) {
    const value = parameters[field.name];
    check(typeof value === 'string' && value.length <= 253, `${field.label} is required`);
    const valid = field.type === 'domain'
      ? /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(value) && !value.endsWith('.example.com')
      : /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}$/.test(value);
    check(valid, `Enter a valid ${field.type} for ${field.label}`);
    values[field.name] = value;
  }
  const spec = { name, image: s.image, ...(s.imageSource ? { imageSource: s.imageSource } : {}), type: s.type || 'container', profiles: s.profiles || ['default'], start: s.start !== false };
  for (const field of ['cpu', 'memory', 'disk', 'target', 'network', 'pool']) if (s[field] !== undefined) spec[field] = s[field];
  for (const [key, field] of Object.entries({ 'user-data': 'cloudInitUserData', 'vendor-data': 'cloudInitVendorData', 'network-config': 'cloudInitNetworkConfig' })) if (s.cloudInit?.[key]) spec[field] = s.cloudInit[key];
  if (template.inputs?.length) {
    let config;
    try { config = JSON.parse(spec.cloudInitUserData.slice(spec.cloudInitUserData.indexOf('\n') + 1)); }
    catch { throw Object.assign(new Error('Parameterized templates require JSON cloud-config'), { statusCode: 400 }); }
    const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
    config.write_files ||= [];
    config.write_files.push({ path: '/etc/anvilonix/inputs.env', permissions: '0600', content: Object.entries(values).map(([key, value]) => `export ${key}=${quote(value)}`).join('\n') + '\n' });
    spec.cloudInitUserData = '#cloud-config\n' + JSON.stringify(config, null, 2) + '\n';
  }
  Object.assign(spec, overrides);
  spec.ports = structuredClone(overrides.ports ?? template.ports ?? []);
  if (spec.type === 'virtual-machine') check(!spec.ports.length, 'VM services use the guest IP; host proxy ports are not supported');
  return spec;
}
