import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret, decryptSecret, hasBackupSecret } from '../lib/secretBox.js';

test('round-trips an object under the right key', () => {
  const box = encryptSecret({ accessKey: 'AK', secretKey: 'SK' }, 'passphrase');
  assert.equal(box.v, 1);
  assert.ok(box.iv && box.tag && box.ct);
  assert.deepEqual(decryptSecret(box, 'passphrase'), { accessKey: 'AK', secretKey: 'SK' });
});

test('a wrong key fails closed', () => {
  const box = encryptSecret({ a: 1 }, 'right');
  assert.throws(() => decryptSecret(box, 'wrong'));
});

test('a tampered ciphertext fails closed', () => {
  const box = encryptSecret({ a: 1 }, 'k');
  const bad = { ...box, ct: Buffer.from('zzzz').toString('base64') };
  assert.throws(() => decryptSecret(bad, 'k'));
});

test('encrypt without a secret throws (feature disabled)', () => {
  assert.equal(hasBackupSecret(''), false);
  assert.throws(() => encryptSecret({ a: 1 }, ''));
});
