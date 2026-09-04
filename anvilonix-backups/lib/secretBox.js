import crypto from 'node:crypto';

function keyFrom(secret) {
  if (!secret) throw Object.assign(new Error('ANVILONIX_SECRET is not set'), { statusCode: 501, expose: true });
  return crypto.createHash('sha256').update(String(secret)).digest(); // 32 bytes
}

export function hasBackupSecret(secret) { return !!secret; }

export function encryptSecret(plaintext, secret) {
  const key = keyFrom(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(plaintext), 'utf8'), cipher.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}

export function decryptSecret(box, secret) {
  const key = keyFrom(secret);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  const pt = Buffer.concat([decipher.update(Buffer.from(box.ct, 'base64')), decipher.final()]);
  return JSON.parse(pt.toString('utf8'));
}
