import { cloudInitPreset } from '../shared/cloudInitPresets.js';

export function applyJarvisAccountSetup(ticket, account) {
  if (!['create_instance', 'recreate_instance'].includes(ticket.kind)) throw Error('Account setup is only supported for instance creation.');
  const spec = structuredClone(ticket.spec);
  if (spec.source?.protocol !== 'simplestreams' || !String(spec.source.alias || '').split('/').includes('cloud')) throw Error('Choose a remote cloud image before adding an account preset.');
  if (!account || typeof account !== 'object' || Array.isArray(account)) throw Error('Invalid account setup.');
  for (const key of ['family', 'username', 'password', 'sshKey']) {
    if (account[key] !== undefined && (typeof account[key] !== 'string' || account[key].length > 16384)) throw Error('Invalid account field.');
  }
  if (Object.keys(spec.config || {}).some(key => /^(cloud-init|user)\.(user-data|vendor-data)$/.test(key) && spec.config[key])) throw Error('This proposal already includes cloud-init user or vendor data. Request a fresh proposal without account YAML to use the account preset.');
  spec.config = { ...spec.config, 'cloud-init.user-data': cloudInitPreset(account) };
  if (spec.type === 'virtual-machine' && !Object.values(spec.devices || {}).some(device => device.source === 'cloud-init:config' && device.type === 'disk')) {
    spec.devices = { ...spec.devices };
    let name = 'cloud-init';
    for (let suffix = 1; spec.devices[name]; suffix++) name = `cloud-init-${suffix}`;
    spec.devices[name] = { type: 'disk', source: 'cloud-init:config' };
  }
  return spec;
}
