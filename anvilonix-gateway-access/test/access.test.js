import test from 'node:test';
import assert from 'node:assert/strict';
import { validateProfiles, createAccessServer } from '../access.mjs';

const profile = {
  id: 'longhorn', label: 'Longhorn', hostname: 'longhorn.example.com',
  issuer: 'https://team.cloudflareaccess.com', audience: 'a'.repeat(64),
  address: '10.0.0.5', port: 80,
};

test('profiles must be well formed and point at a private backend', () => {
  assert.deepEqual(validateProfiles([]), []);
  assert.deepEqual(validateProfiles([profile]), [profile]);
  assert.throws(() => validateProfiles([{ ...profile, address: '8.8.8.8' }]), /backend binding/);
  assert.throws(() => validateProfiles([{ ...profile, port: 2019 }]), /backend binding/);
  assert.throws(() => validateProfiles([{ ...profile, issuer: 'https://evil.example.com' }]), /Invalid Access profile/);
  assert.throws(() => validateProfiles([profile, { ...profile }]), /Invalid Access profile/);
});

test('the verifier answers health checks and refuses requests without a valid token', async (t) => {
  const server = createAccessServer([profile], { keySetFactory: () => async () => { throw new Error('no keys'); } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/healthz`)).status, 200);
  const noToken = await fetch(`${base}/verify/longhorn`, { headers: { 'x-forwarded-host': profile.hostname } });
  assert.equal(noToken.status, 401);
  const badToken = await fetch(`${base}/verify/longhorn`, { headers: { 'x-forwarded-host': profile.hostname, 'cf-access-jwt-assertion': 'x'.repeat(40) } });
  assert.equal(badToken.status, 401);
  assert.equal((await fetch(`${base}/verify/other`)).status, 401);
  assert.equal((await fetch(`${base}/elsewhere`)).status, 404);
});
