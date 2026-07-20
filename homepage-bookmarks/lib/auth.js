import bcrypt from 'bcrypt';
import { createHmac } from 'crypto';

/**
 * Hash a password using bcrypt with exactly 10 rounds.
 * @param {string} password - The plaintext password to hash
 * @returns {Promise<string>} The bcrypt hash
 */
export async function hashPassword(password) {
  return await bcrypt.hash(password, 10);
}

/**
 * Verify a password against a bcrypt hash.
 * @param {string} password - The plaintext password to verify
 * @param {string} hash - The bcrypt hash to compare against
 * @returns {Promise<boolean>} True if password matches, false otherwise
 */
export async function verifyPassword(password, hash) {
  return await bcrypt.compare(password, hash);
}

/**
 * Sign a session with HMAC-SHA256.
 * Creates a signed session cookie value with format: base64(payload) + '.' + hex(signature)
 * @param {string} username - The username to include in the session
 * @param {string} secret - The secret key for signing
 * @returns {string} The signed session cookie value
 */
export function signSession(username, secret) {
  // Create payload with username and issued-at timestamp
  const payload = {
    username,
    iat: Date.now()
  };

  // Encode payload as base64
  const payloadBase64 = Buffer.from(JSON.stringify(payload)).toString('base64');

  // Sign payload with HMAC-SHA256
  const hmac = createHmac('sha256', secret);
  hmac.update(payloadBase64);
  const signature = hmac.digest('hex');

  // Return signed session: base64(payload) + '.' + hex(signature)
  return `${payloadBase64}.${signature}`;
}

/**
 * Verify a signed session cookie.
 * Checks both the signature and the age of the session.
 * @param {string} cookieValue - The signed session cookie value
 * @param {string} secret - The secret key for signing
 * @param {number} expiryMs - The maximum age of the session in milliseconds
 * @returns {Object|null} The session data { username, iat } if valid, null if invalid or expired
 */
export function verifySession(cookieValue, secret, expiryMs) {
  try {
    // Split the cookie into payload and signature
    const parts = cookieValue.split('.');
    if (parts.length !== 2) {
      return null;
    }

    const [payloadBase64, signature] = parts;

    // Recreate the HMAC signature to verify
    const hmac = createHmac('sha256', secret);
    hmac.update(payloadBase64);
    const expectedSignature = hmac.digest('hex');

    // Verify signature matches
    if (signature !== expectedSignature) {
      return null;
    }

    // Decode payload
    const payloadBuffer = Buffer.from(payloadBase64, 'base64');
    const payload = JSON.parse(payloadBuffer.toString('utf-8'));

    // Check age against expiry
    const now = Date.now();
    const age = now - payload.iat;

    if (age > expiryMs) {
      return null;
    }

    // Return the session data
    return {
      username: payload.username,
      iat: payload.iat
    };
  } catch (err) {
    // Any parsing or validation error returns null
    return null;
  }
}
