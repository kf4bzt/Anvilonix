// Copied from ansible-incus/lib/redact.js.
export function redactSecrets(text, secrets = []) {
  let out = String(text);
  for (const s of secrets) {
    const v = s == null ? '' : String(s);
    if (v.length >= 4) out = out.split(v).join('***');
  }
  return out;
}
