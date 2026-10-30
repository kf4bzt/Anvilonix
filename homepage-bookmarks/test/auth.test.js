import assert from 'assert';
import { test } from 'node:test';
import { hashPassword, verifyPassword, signSession, verifySession } from '../lib/auth.js';

test('testHashAndVerifyPassword', async () => {
  const password = 'testPassword123!@#';

  // Hash the password
  const hash = await hashPassword(password);

  // Verify the hash is a string
  assert.strictEqual(typeof hash, 'string');

  // Hash should not be the plaintext password
  assert.notStrictEqual(hash, password);

  // Verify the correct password matches
  const match = await verifyPassword(password, hash);
  assert.strictEqual(match, true);

  // Verify wrong password does not match
  const wrongMatch = await verifyPassword('wrongPassword', hash);
  assert.strictEqual(wrongMatch, false);
});

test('testSignAndVerifySession', async () => {
  const username = 'testuser';
  const secret = 'mysecret123';

  // Sign the session
  const cookieValue = signSession(username, secret);

  // Should be a string with dot separator
  assert.strictEqual(typeof cookieValue, 'string');
  assert(cookieValue.includes('.'), 'Cookie should contain dot separator');

  // Verify the session with 7-day expiry (604800000 ms)
  const sessionData = verifySession(cookieValue, secret, 604800000);

  // Should return object with username
  assert.strictEqual(typeof sessionData, 'object');
  assert.strictEqual(sessionData.username, username);
  assert.strictEqual(typeof sessionData.iat, 'number');
});

test('testSessionExpiryCheck', async () => {
  const username = 'testuser';
  const secret = 'mysecret123';

  // Sign the session
  const cookieValue = signSession(username, secret);

  // Wait well past the expiry. Timers and Date.now() use different clocks, so
  // a 2ms wait against a 1ms expiry sometimes measured as 1ms and passed.
  await new Promise(resolve => setTimeout(resolve, 25));

  // Verify with a short expiry (5ms) - should be expired
  const sessionData = verifySession(cookieValue, secret, 5);

  // Should return null because it's expired
  assert.strictEqual(sessionData, null);
});

test('testSessionTamperingDetection', async () => {
  const username = 'testuser';
  const secret = 'mysecret123';

  // Sign the session
  const cookieValue = signSession(username, secret);

  // Tamper with the signature by changing the last character
  const parts = cookieValue.split('.');
  assert.strictEqual(parts.length, 2, 'Cookie should have exactly 2 parts');

  // Modify the signature part
  const tamperedSignature = parts[1].slice(0, -1) + (parts[1][parts[1].length - 1] === 'a' ? 'b' : 'a');
  const tamperedCookie = parts[0] + '.' + tamperedSignature;

  // Verify should return null for tampered cookie
  const sessionData = verifySession(tamperedCookie, secret, 604800000);
  assert.strictEqual(sessionData, null);
});
