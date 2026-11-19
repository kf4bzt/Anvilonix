// Build the create-instance spec sent to Incus from a small request body.
// Extracted verbatim from routes/instances.js so both the direct Create
// dialog's route and Jarvis's create_instance write tool build a spec
// through the exact same validated path — Jarvis cannot propose a shape
// the normal UI wouldn't also accept.
import { proxyDevicesFromPorts } from './ports.js';
import { buildDevices } from './profileForm.js';

export function buildCreateSpec(body, { rootDeviceName = 'root' } = {}) {
  const isOci = body.protocol === 'oci';
  const spec = {
    name: body.name,
    type: isOci ? 'container' : (body.type === 'virtual-machine' ? 'virtual-machine' : 'container'),
  };
  if (body.imageFingerprint) {
    spec.source = { type: 'image', fingerprint: body.imageFingerprint };
  } else if (body.imageSource === 'local') {
    // An image published on this server (golden image); no remote server.
    if (typeof body.image !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,62}$/.test(body.image)) throw new Error('Invalid local image name');
    spec.source = { type: 'image', alias: body.image };
  } else if (isOci) {
    spec.source = { type: 'image', alias: body.image, server: body.imageServer || 'https://docker.io', protocol: 'oci' };
  } else {
    // `images:` is an Incus CLI remote name, not part of a simplestreams alias.
    const alias = typeof body.image === 'string' ? body.image.trim().replace(/^images:/, '') : body.image;
    if (typeof alias === 'string' && (!alias || alias.includes(':'))) throw new Error('Use a Linux image alias such as ubuntu/noble/cloud; custom CLI remote prefixes are not supported.');
    spec.source = {
      type: 'image',
      alias,
      server: body.imageServer || 'https://images.linuxcontainers.org',
      protocol: 'simplestreams',
    };
  }
  if (Array.isArray(body.profiles) && body.profiles.length) spec.profiles = body.profiles;
  const config = {};
  if (body.cpu) config['limits.cpu'] = String(body.cpu);
  if (body.memory) config['limits.memory'] = String(body.memory);
  // Same three keys as the instance Config/Profile editors — cloud-init runs once, on
  // first boot, so setting these at create time (rather than patching them in afterward)
  // is the only way they actually take effect.
  if (body.cloudInitUserData) config['cloud-init.user-data'] = String(body.cloudInitUserData);
  if (body.cloudInitVendorData) config['cloud-init.vendor-data'] = String(body.cloudInitVendorData);
  if (body.cloudInitNetworkConfig) config['cloud-init.network-config'] = String(body.cloudInitNetworkConfig);
  if (Object.keys(config).length) spec.config = config;
  const devices = {};
  // Generic devices (GitOps/Jarvis create_instance's `devices:` array) apply first, so the
  // UI-form-specific root-disk/VM-agent-disk logic below still wins on a key collision —
  // same last-write-wins precedence already used between those two blocks.
  if (Array.isArray(body.devices) && body.devices.length) Object.assign(devices, buildDevices(body.devices));
  if (body.disk || body.pool) {
    devices[rootDeviceName] = { type: 'disk', path: '/', ...(body.pool ? { pool: body.pool } : {}), ...(body.disk ? { size: String(body.disk) } : {}) };
  }
  Object.assign(devices, proxyDevicesFromPorts(body.ports));
  // VMs require the agent config drive or they refuse to start ("requires an
  // agent:config disk be added"). The incus CLI adds this automatically; the API
  // does not, so add it ourselves for VMs unless the caller already defined one.
  if (spec.type === 'virtual-machine') {
    // The guest setup script looks for the CD-ROM serial derived from this name.
    const existing = Object.entries(devices).find(([, device]) => device.type === 'disk' && device.source === 'agent:config');
    if (devices.agent && existing?.[0] !== 'agent') throw new Error('The device name "agent" is reserved for the VM agent disk.');
    if (existing && existing[0] !== 'agent') delete devices[existing[0]];
    devices.agent = existing ? existing[1] : { source: 'agent:config', type: 'disk' };
  }
  // Deliver cloud-init independently of the guest agent on first boot.
  if (spec.type === 'virtual-machine' && (body.cloudInitUserData || body.cloudInitVendorData || body.cloudInitNetworkConfig)
      && !Object.values(devices).some(device => device.type === 'disk' && device.source === 'cloud-init:config')) {
    let name = 'cloud-init';
    for (let suffix = 1; devices[name]; suffix++) name = `cloud-init-${suffix}`;
    devices[name] = { type: 'disk', source: 'cloud-init:config' };
  }
  if (Object.keys(devices).length) spec.devices = devices;
  return spec;
}
