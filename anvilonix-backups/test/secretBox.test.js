import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptSecret, decryptSecret, hasBackupSecret } from '../lib/secretBox.js';

test('round-trips a plaintext object', () => {
  const box = encryptSecret({ accessKey: 'AKIA...', secretKey: 'shh' }, 'test-secret');
  assert.deepEqual(decryptSecret(box, 'test-secret'), { accessKey: 'AKIA...', secretKey: 'shh' });
});

test('decrypt fails with the wrong secret', () => {
  const box = encryptSecret({ a: 1 }, 'right-secret');
  assert.throws(() => decryptSecret(box, 'wrong-secret'));
});

test('encryptSecret/decryptSecret throw a clear error when no secret is configured', () => {
  assert.throws(() => encryptSecret({ a: 1 }, ''), /ANVILONIX_SECRET is not set/);
});

test('hasBackupSecret reflects whether a secret is configured', () => {
  assert.equal(hasBackupSecret(''), false);
  assert.equal(hasBackupSecret('x'), true);
});
