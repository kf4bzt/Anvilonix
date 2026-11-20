import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';
import { base32Encode, base32Decode, hotp, totp, verifyTotp, stepAt, otpauthUri, generateRecoveryCodes, hashRecoveryCode, matchRecoveryCode, generateSecret } from '../lib/totp.js';

test('TOTP matches RFC 6238 (SHA-1) and RFC 4226, with base32 round trips', () => {
  const s = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(s, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode(s), Buffer.from('12345678901234567890'));
  for (const [t, code] of [[59, '94287082'], [1111111109, '07081804'], [1234567890, '89005924'], [20000000000, '65353130']]) assert.equal(hotp(s, Math.floor(t / 30), 8), code);
  assert.deepEqual([0, 1, 2].map((c) => hotp(s, c)), ['755224', '287082', '359152']);
  assert.equal(generateSecret().length, 32);
  assert.match(otpauthUri({ secret: s, account: 'alice' }), /^otpauth:\/\/totp\/Anvilonix%3Aalice\?secret=GEZD.*&issuer=Anvilonix&algorithm=SHA1&digits=6&period=30$/);
});

test('codes allow one step of drift, refuse reuse and malformed input', () => {
  const s = generateSecret(), now = 1_800_000_000_000, step = stepAt(now);
  assert.equal(verifyTotp(s, totp(s, now), { now }), step);
  assert.equal(verifyTotp(s, totp(s, now - 30000), { now }), step - 1);
  assert.equal(verifyTotp(s, totp(s, now + 30000), { now }), step + 1);
  assert.equal(verifyTotp(s, totp(s, now - 90000), { now }), null);
  assert.equal(verifyTotp(s, totp(s, now), { now, lastStep: step }), null);
  for (const bad of ['', '12345', '1234567', 'abcdef', 123456, null]) assert.equal(verifyTotp(s, bad, { now }), null);
});

test('recovery codes: ten distinct, matched case- and dash-insensitively, by hash', () => {
  const codes = generateRecoveryCodes(), hashes = codes.map(hashRecoveryCode);
  assert.equal(new Set(codes).size, 10);
  assert.match(codes[0], /^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  assert.equal(matchRecoveryCode(codes[3].toLowerCase().replace('-', ''), hashes), 3);
  assert.equal(matchRecoveryCode('AAAAA-AAAAA', hashes), -1);
  assert.equal(matchRecoveryCode('short', hashes), -1);
});

test('turning two-factor on, signing in with a code or recovery code, and turning it off', async () => {
  const { app: a, dir } = await makeApp({ users: [{ username: 'op', role: 'operator' }], backupSecret: 'sek' });
  const op = await loggedInAgent(a, 'pw', 'op');
  assert.deepEqual((await op.get('/api/me/2fa')).body, { available: true, enabled: false, enabledAt: null, recoveryCodesLeft: null });
  assert.equal((await op.post('/api/me/2fa/setup').send({ currentPassword: 'wrong' })).status, 400);
  const setup = (await op.post('/api/me/2fa/setup').send({ currentPassword: 'pw' }).expect(200)).body;
  assert.match(setup.uri, /^otpauth:\/\/totp\/Anvilonix%3Aop\?secret=/);
  // The secret is stored encrypted, never in plain text.
  assert.equal((await readFile(join(dir, 'users.json'), 'utf8')).includes(setup.secret), false);
  assert.equal((await op.post('/api/me/2fa/enable').send({ code: '000000' })).status, 400);
  const enabled = (await op.post('/api/me/2fa/enable').send({ code: totp(setup.secret) }).expect(200)).body;
  assert.equal(enabled.recoveryCodes.length, 10);
  assert.equal((await op.get('/api/me')).body.twoFactor, true);
  assert.equal((await op.post('/api/me/2fa/setup').send({ currentPassword: 'pw' })).status, 409);

  // Password alone asks for the code; a wrong code fails; the next code works once.
  const asked = await request(a).post('/login').send({ username: 'op', password: 'pw' });
  assert.equal(asked.status, 401);
  assert.equal(asked.body.twoFactorRequired, true);
  assert.equal((await request(a).post('/login').send({ username: 'op', password: 'wrong', code: totp(setup.secret) })).status, 401);
  const wrongCode = await request(a).post('/login').send({ username: 'op', password: 'pw', code: '000000' });
  assert.deepEqual([wrongCode.status, wrongCode.body.error], [401, 'invalid two-factor code']);
  const next = totp(setup.secret, Date.now() + 30000);
  const agent = request.agent(a);
  assert.equal((await agent.post('/login').send({ username: 'op', password: 'pw', code: next })).status, 200);
  assert.equal((await agent.get('/api/me')).status, 200);
  assert.equal((await request(a).post('/login').send({ username: 'op', password: 'pw', code: next })).status, 401, 'a code cannot be used twice');

  // A recovery code works once and is used up.
  const rc = await request(a).post('/login').send({ username: 'op', password: 'pw', recoveryCode: enabled.recoveryCodes[0] });
  assert.equal(rc.status, 200);
  assert.equal(rc.body.recoveryCodesLeft, 9);
  assert.equal((await request(a).post('/login').send({ username: 'op', password: 'pw', recoveryCode: enabled.recoveryCodes[0] })).status, 401);
  assert.equal((await op.get('/api/me/2fa')).body.recoveryCodesLeft, 9);

  // New recovery codes and turning it off need the password and a code.
  assert.equal((await op.post('/api/me/2fa/recovery-codes').send({ currentPassword: 'pw' })).status, 400);
  const fresh = (await op.post('/api/me/2fa/recovery-codes').send({ currentPassword: 'pw', recoveryCode: enabled.recoveryCodes[1] }).expect(200)).body.recoveryCodes;
  assert.equal(fresh.length, 10);
  assert.equal((await op.post('/api/me/2fa/disable').send({ currentPassword: 'pw', recoveryCode: enabled.recoveryCodes[2] })).status, 400, 'old recovery codes were replaced');
  await op.post('/api/me/2fa/disable').send({ currentPassword: 'pw', recoveryCode: fresh[0] }).expect(200);
  assert.equal((await request(a).post('/login').send({ username: 'op', password: 'pw' })).status, 200);
});

test('administrators see who uses two-factor and can reset it for someone else, not themselves', async () => {
  const { app: a } = await makeApp({ users: [{ username: 'op', role: 'operator' }], backupSecret: 'sek' });
  const op = await loggedInAgent(a, 'pw', 'op');
  const { secret } = (await op.post('/api/me/2fa/setup').send({ currentPassword: 'pw' })).body;
  await op.post('/api/me/2fa/enable').send({ code: totp(secret) }).expect(200);
  const admin = await loggedInAgent(a);
  const users = (await admin.get('/api/users')).body;
  const target = users.find((u) => u.username === 'op'), self = users.find((u) => u.username === 'admin');
  assert.equal(target.twoFactor, true);
  assert.equal(JSON.stringify(users).includes('secretEnc'), false);
  assert.equal((await op.delete(`/api/users/${target.id}/2fa`)).status, 403);
  assert.equal((await admin.delete(`/api/users/${self.id}/2fa`)).status, 400);
  assert.equal((await admin.delete(`/api/users/${target.id}/2fa`).expect(200)).body.twoFactor, false);
  assert.equal((await request(a).post('/login').send({ username: 'op', password: 'pw' })).status, 200);
});

test('without BACKUP_SECRET two-factor cannot be turned on', async () => {
  const { app: a } = await makeApp({ backupSecret: '' });
  const admin = await loggedInAgent(a);
  assert.equal((await admin.get('/api/me/2fa')).body.available, false);
  assert.equal((await admin.post('/api/me/2fa/setup').send({ currentPassword: 'pw' })).status, 501);
});

test('repeated wrong codes are rate limited', async () => {
  const { app: a } = await makeApp({ users: [{ username: 'op', role: 'operator' }], backupSecret: 'sek' });
  const op = await loggedInAgent(a, 'pw', 'op');
  const { secret } = (await op.post('/api/me/2fa/setup').send({ currentPassword: 'pw' })).body;
  await op.post('/api/me/2fa/enable').send({ code: totp(secret) }).expect(200);
  let last;
  for (let i = 0; i < 6; i++) last = await request(a).post('/login').send({ username: 'op', password: 'pw', code: '000000' });
  assert.equal(last.status, 429);
});
