// Pure network forward logic. Incus keys a forward by its listen address and keeps a list
// of port rules: { listen_address, description, config: { target_address? }, ports: [
// { protocol, listen_port, target_address, target_port, description } ] }. Control edits one
// rule at a time and creates or deletes the forward around it.
import { isIP } from 'node:net';

export const FORWARD_PROTOCOLS = ['tcp', 'udp'];

const PORT_RE = /^([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$/;
const MEMBER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode, expose: true }); };

export function validateForwardForm(values) {
  const errors = [];
  if (!values.listenAddress || !isIP(String(values.listenAddress))) errors.push('valid listen address required (IPv4 or IPv6)');
  if (!values.listenPort || !PORT_RE.test(String(values.listenPort))) errors.push('valid listen port required (1-65535)');
  if (!values.protocol || !FORWARD_PROTOCOLS.includes(values.protocol)) errors.push('protocol must be tcp or udp');
  if (!values.targetAddress || !isIP(String(values.targetAddress))) errors.push('valid target address required (IPv4 or IPv6)');
  else if (values.listenAddress && isIP(String(values.listenAddress)) !== isIP(String(values.targetAddress))) errors.push('listen and target addresses must be the same IP family');
  if (!values.targetPort || !PORT_RE.test(String(values.targetPort))) errors.push('valid target port required (1-65535)');
  // eslint-disable-next-line no-control-regex -- reject control characters in the submitted description
  if (values.description !== undefined && (typeof values.description !== 'string' || values.description.length > 255 || /[\u0000-\u001f\u007f]/.test(values.description))) errors.push('description must be at most 255 printable characters');
  if (values.target !== undefined && values.target !== null && values.target !== '' && !MEMBER_RE.test(String(values.target))) errors.push('invalid cluster member');
  return { ok: errors.length === 0, errors };
}

export function forwardRule(values) {
  const v = validateForwardForm(values);
  if (!v.ok) fail(v.errors.join('; '));
  return { listenAddress: String(values.listenAddress), protocol: values.protocol, listenPort: String(values.listenPort),
    targetAddress: String(values.targetAddress), targetPort: String(values.targetPort), description: values.description || '' };
}

export function normalizeNetworkForward(f) {
  return {
    listenAddress: f.listen_address || '',
    description: f.description || '',
    defaultTarget: f.config?.target_address || '',
    location: f.location && f.location !== 'none' ? f.location : null,
    ports: (Array.isArray(f.ports) ? f.ports : []).map((p) => ({
      protocol: p.protocol || '', listenPort: String(p.listen_port ?? ''),
      targetAddress: p.target_address || '', targetPort: String(p.target_port ?? ''), description: p.description || '',
    })),
  };
}

const sameRule = (p, protocol, listenPort) => p.protocol === protocol && String(p.listen_port) === String(listenPort);
const writable = (f) => ({ description: f.description || '', config: f.config || {}, ports: Array.isArray(f.ports) ? f.ports : [] });

// -> { method: 'POST', body } for a new listen address, or { method: 'PUT', body } to append.
export function addForwardRule(existing, rule) {
  const port = { protocol: rule.protocol, listen_port: rule.listenPort, target_address: rule.targetAddress, target_port: rule.targetPort, ...(rule.description ? { description: rule.description } : {}) };
  if (!existing) return { method: 'POST', body: { listen_address: rule.listenAddress, description: '', config: {}, ports: [port] } };
  const current = writable(existing);
  // Single-port rules only; Incus also rejects overlaps inside a range, which it reports itself.
  if (current.ports.some((p) => sameRule(p, rule.protocol, rule.listenPort))) fail(`${rule.listenAddress} ${rule.protocol}/${rule.listenPort} is already forwarded`, 409);
  return { method: 'PUT', body: { ...current, ports: [...current.ports, port] } };
}

// -> { method: 'PUT', body } without the rule, or { method: 'DELETE' } when nothing would remain.
export function removeForwardRule(existing, { protocol, listenPort }) {
  const current = writable(existing);
  if (!current.ports.some((p) => sameRule(p, protocol, listenPort))) fail('That forward rule no longer exists. Refresh and check the current rules.', 409);
  const ports = current.ports.filter((p) => !sameRule(p, protocol, listenPort));
  if (!ports.length && !current.config.target_address) return { method: 'DELETE' };
  return { method: 'PUT', body: { ...current, ports } };
}
