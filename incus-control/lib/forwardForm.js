// Pure network forward form logic: schema, config building, validation.

export const FORWARD_PROTOCOLS = ['tcp', 'udp'];

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const PORT_RE = /^([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$/;

export function validateForwardForm(values) {
  const errors = [];
  if (!values.listenPort || !PORT_RE.test(String(values.listenPort))) {
    errors.push('valid listen port required (1-65535)');
  }
  if (!values.protocol || !FORWARD_PROTOCOLS.includes(values.protocol)) {
    errors.push('protocol must be tcp or udp');
  }
  if (!values.targetAddress) {
    errors.push('target address required');
  }
  if (!values.targetPort || !PORT_RE.test(String(values.targetPort))) {
    errors.push('valid target port required (1-65535)');
  }
  return { ok: errors.length === 0, errors };
}

export function buildForwardConfig(values) {
  const config = {
    listen_port: String(values.listenPort),
    protocol: values.protocol,
    target_address: String(values.targetAddress),
    target_port: String(values.targetPort),
  };
  if (values.description) config.description = String(values.description);
  if (values.listenAddress) config.listen_address = String(values.listenAddress);
  return config;
}