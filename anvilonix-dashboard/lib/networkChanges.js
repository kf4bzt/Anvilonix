// Review helpers for editing or deleting a managed bridge. Only description, IPv4 NAT
// and MTU are editable: addressing and DHCP changes disrupt running guests.
const bad = (message, statusCode = 400) => Object.assign(new Error(message), {statusCode, expose: true});
const flag = v => v === true || v === 'true';

export function networkState(raw) {
  return {description: raw.description || '', nat: flag(raw.config?.['ipv4.nat']), mtu: raw.config?.['bridge.mtu'] || '', ipv4: raw.config?.['ipv4.address'] || '', usedBy: Array.isArray(raw.used_by) ? raw.used_by.length : null};
}

export function changeSpec(intent, raw) {
  const name = intent?.name;
  if (raw?.name !== name || raw.type !== 'bridge' || raw.managed !== true) throw bad('Only managed bridges can be changed here');
  if (raw.status !== 'Created') throw bad('The network must report Created before it can be changed', 409);
  const state = networkState(raw);
  if (intent.action === 'delete') {
    if (state.usedBy !== 0) throw bad('The network is still referenced by instances or profiles; detach it first', 409);
    return {spec: {action: 'delete', name}, state};
  }
  if (intent.action !== 'edit') throw bad('Unknown network action');
  const description = intent.description ?? state.description, nat = intent.nat ?? state.nat, mtu = String(intent.mtu || state.mtu);
  if (typeof description !== 'string' || description.length > 255) throw bad('Description must be at most 255 characters');
  if (typeof nat !== 'boolean') throw bad('NAT must be enabled or disabled');
  if (mtu && !(/^\d{4}$/.test(mtu) && mtu >= 1280 && mtu <= 9000)) throw bad('MTU must be between 1280 and 9000');
  if (nat !== state.nat && (!state.ipv4 || state.ipv4 === 'none')) throw bad('NAT needs an IPv4 gateway on this bridge');
  const changes = Object.entries({description: [state.description, description], nat: [state.nat, nat], mtu: [state.mtu, mtu]}).filter(([, [a, b]]) => a !== b).map(([field, [from, to]]) => ({field, from, to}));
  if (!changes.length) throw bad('Nothing changed');
  return {spec: {action: 'edit', name, description, nat, mtu, changes}, state};
}
