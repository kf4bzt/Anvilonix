// Web Push (RFC 8030) with message encryption (RFC 8291, aes128gcm) and VAPID (RFC 8292),
// built on node:crypto. A browser that turns on notifications gives the Dashboard a push
// endpoint at its browser vendor's push service and two keys; Control encrypts each alert to
// those keys and posts it there, signed with this installation's VAPID key. The push service
// sees only ciphertext.
import { createECDH, createCipheriv, generateKeyPairSync, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const hkdf = (salt, ikm, info, length) => Buffer.from(hkdfSync('sha256', ikm, salt, info, length));

// Push services of the browsers that support Web Push. Control posts only to these, so a
// saved subscription can't make it send requests anywhere else on the network.
export const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com'];

export function checkEndpoint(endpoint) {
  let u; try { u = new URL(endpoint); } catch { return 'The push endpoint is not a URL'; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || endpoint.length > 1024) return 'The push endpoint must be a plain https URL';
  const host = u.hostname.toLowerCase();
  if (!PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return `Push service ${host} is not supported`;
  return null;
}

// A new P-256 key pair: the public key as the browser wants it (65-byte uncompressed point,
// base64url) and the private key as PKCS#8 PEM.
export function generateVapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')])), privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }) };
}

// The VAPID Authorization header for one push service origin, valid for 12 hours.
export function vapidAuthorization(endpoint, { publicKey, privateKey }, subject, now = Date.now()) {
  const enc = (o) => b64u(JSON.stringify(o));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key: createPrivateKey(privateKey), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(signature)}, k=${publicKey}`;
}

// RFC 8291: one record, encrypted to the browser's p256dh key and auth secret.
export function encryptPayload({ p256dh, auth }, plaintext, { salt = randomBytes(16), serverKey = null } = {}) {
  const ecdh = createECDH('prime256v1');
  if (serverKey) ecdh.setPrivateKey(serverKey); else ecdh.generateKeys();
  const uaPublic = Buffer.from(p256dh, 'base64url'), authSecret = Buffer.from(auth, 'base64url'), asPublic = ecdh.getPublicKey();
  if (uaPublic.length !== 65 || authSecret.length !== 16) throw Object.assign(new Error('Invalid subscription keys'), { statusCode: 400, expose: true });
  const ikm = hkdf(authSecret, ecdh.computeSecret(uaPublic), Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const sealed = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21); salt.copy(header, 0); header.writeUInt32BE(4096, 16); header[20] = asPublic.length;
  return Buffer.concat([header, asPublic, sealed]);
}

// Posts one message. Resolves {ok:true}, or {ok:false, gone, status, error}: gone means the
// browser unsubscribed (404/410) and the subscription should be removed.
export async function sendPush(subscription, payload, { vapid, subject, urgency = 'normal', ttlSeconds = 86400, fetcher = fetch, now = Date.now() } = {}) {
  const bad = checkEndpoint(subscription.endpoint);
  if (bad) return { ok: false, gone: true, status: 0, error: bad };
  const body = encryptPayload(subscription.keys, JSON.stringify(payload));
  let res;
  try {
    res = await fetcher(subscription.endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), body,
      headers: { 'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', ttl: String(ttlSeconds), urgency, authorization: vapidAuthorization(subscription.endpoint, vapid, subject, now) },
    });
  } catch (e) { return { ok: false, gone: false, status: 0, error: `Push service not reachable (${String(e.cause?.code || e.name || e.message).slice(0, 80)})` }; }
  await res.arrayBuffer().catch(() => {});
  if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
  return { ok: false, gone: res.status === 404 || res.status === 410, status: res.status, error: `Push service answered HTTP ${res.status}` };
}
