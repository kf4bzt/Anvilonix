// Time-based one-time passwords (RFC 6238: HMAC-SHA1, 30-second steps, 6 digits), the
// format every authenticator app accepts, and one-time recovery codes.
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;

export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('invalid base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// 160-bit secret, base32 (32 characters), as RFC 4226 recommends.
export const generateSecret = () => base32Encode(crypto.randomBytes(20));

export function hotp(secretBase32, counter, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secretBase32)).update(msg).digest();
  const offset = h[h.length - 1] & 15;
  const code = (h.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(code).padStart(digits, '0');
}

export const stepAt = (ms) => Math.floor(ms / 1000 / STEP_SECONDS);
export const totp = (secretBase32, ms = Date.now()) => hotp(secretBase32, stepAt(ms));

// The time step a code matches, allowing one step of clock drift either way, or null.
// A step at or before lastStep is refused, so a code cannot be used twice.
export function verifyTotp(secretBase32, code, { now = Date.now(), lastStep = -1, window = 1 } = {}) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const current = stepAt(now);
  for (let d = -window; d <= window; d++) {
    const step = current + d;
    if (step <= lastStep) continue;
    const expected = hotp(secretBase32, step);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return step;
  }
  return null;
}

export function otpauthUri({ secret, account, issuer = 'Anvilonix' }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
}

// Recovery codes: ten of xxxxx-xxxxx (base32, 50 bits each). Only their SHA-256 is stored.
const normaliseRecovery = (code) => String(code).toUpperCase().replace(/[\s-]/g, '');
export const hashRecoveryCode = (code) => crypto.createHash('sha256').update(normaliseRecovery(code)).digest('hex');
export function generateRecoveryCodes(count = 10) {
  return Array.from({ length: count }, () => { const c = base32Encode(crypto.randomBytes(7)).slice(0, 10); return `${c.slice(0, 5)}-${c.slice(5)}`; });
}
// The index of the matching stored hash, or -1.
export function matchRecoveryCode(code, hashes) {
  if (typeof code !== 'string' || normaliseRecovery(code).length !== 10) return -1;
  const h = Buffer.from(hashRecoveryCode(code), 'hex');
  let found = -1;
  (hashes || []).forEach((stored, i) => { const s = Buffer.from(String(stored), 'hex'); if (s.length === h.length && crypto.timingSafeEqual(s, h)) found = i; });
  return found;
}
