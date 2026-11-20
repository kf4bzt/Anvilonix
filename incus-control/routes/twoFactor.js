import { Router } from 'express';
import { verifyPassword } from '../auth/auth.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { createLoginRateLimiter } from '../lib/loginRateLimiter.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';
import { generateSecret, otpauthUri, verifyTotp, generateRecoveryCodes, hashRecoveryCode } from '../lib/totp.js';
import { checkSecondFactor } from '../lib/twoFactor.js';

// Your own two-factor sign-in (any role). Turning it on: setup (current password) gives a
// secret for an authenticator app; enable (a code from the app) switches it on and returns
// ten recovery codes, shown once. Turning it off or replacing the recovery codes needs the
// current password and a code (or a recovery code). Administrators reset a user's
// two-factor from the user routes.
const PENDING_MS = 15 * 60 * 1000;

export function twoFactorRoutes({ getUserStore, getBackupSecret, limiter = createLoginRateLimiter({ maxPerAccount: 5, maxPerIp: 20 }), now = Date.now }) {
  const router = Router();
  const me = async (req) => {
    const user = await getUserStore().get(req.session.userId);
    if (!user) throw Object.assign(new Error('unknown user'), { statusCode: 401, expose: true });
    return user;
  };
  const blocked = (req, res, user) => {
    const wait = limiter.retryAfterSeconds(req.ip, user.username);
    if (!wait) return false;
    res.set('Retry-After', String(wait));
    res.status(429).json({ error: 'too many incorrect attempts — try again later' });
    return true;
  };
  const wrong = (req, res, user, error) => { limiter.recordFailure(req.ip, user.username); res.status(400).json({ error }); };
  const needSecret = (res) => {
    if (getBackupSecret()) return false;
    res.status(501).json({ error: 'two-factor sign-in requires BACKUP_SECRET' });
    return true;
  };
  const issueRecovery = () => { const codes = generateRecoveryCodes(); return { codes, hashes: codes.map(hashRecoveryCode) }; };

  router.get('/api/me/2fa', asyncHandler(async (req, res) => {
    const user = await me(req), t = user.totp;
    res.json({ available: !!getBackupSecret(), enabled: !!t?.enabled, enabledAt: t?.enabledAt || null, recoveryCodesLeft: t?.enabled ? (t.recoveryHashes || []).length : null });
  }));

  router.post('/api/me/2fa/setup', asyncHandler(async (req, res) => {
    if (needSecret(res)) return;
    const user = await me(req);
    if (blocked(req, res, user)) return;
    if (user.totp?.enabled) return res.status(409).json({ error: 'two-factor sign-in is already on' });
    if (!(await verifyPassword(req.body?.currentPassword || '', user.passwordHash))) return wrong(req, res, user, 'current password incorrect');
    const secret = generateSecret();
    await getUserStore().update(user.id, { totpPending: { secretEnc: encryptSecret({ secret }, getBackupSecret()), createdAt: new Date(now()).toISOString() } });
    res.json({ secret, uri: otpauthUri({ secret, account: user.username }) });
  }));

  router.post('/api/me/2fa/enable', asyncHandler(async (req, res) => {
    if (needSecret(res)) return;
    const user = await me(req), pending = user.totpPending;
    if (blocked(req, res, user)) return;
    if (user.totp?.enabled) return res.status(409).json({ error: 'two-factor sign-in is already on' });
    if (!pending || now() - Date.parse(pending.createdAt) > PENDING_MS) return res.status(400).json({ error: 'start the setup again; it expires after 15 minutes' });
    const { secret } = decryptSecret(pending.secretEnc, getBackupSecret());
    const step = verifyTotp(secret, String(req.body?.code || '').trim(), { now: now() });
    if (step === null) return wrong(req, res, user, 'that code does not match; check the time on your phone and try the next code');
    const { codes, hashes } = issueRecovery();
    await getUserStore().update(user.id, { totpPending: null, totp: { enabled: true, secretEnc: pending.secretEnc, lastStep: step, recoveryHashes: hashes, enabledAt: new Date(now()).toISOString() } });
    limiter.recordSuccess(req.ip, user.username);
    res.json({ ok: true, recoveryCodes: codes });
  }));

  // Password plus a current code (or a recovery code) for the changes below.
  async function confirm(req, res) {
    if (needSecret(res)) return null;
    const user = await me(req);
    if (blocked(req, res, user)) return null;
    if (!user.totp?.enabled) { res.status(409).json({ error: 'two-factor sign-in is off' }); return null; }
    if (!(await verifyPassword(req.body?.currentPassword || '', user.passwordHash))) { wrong(req, res, user, 'current password incorrect'); return null; }
    const check = await checkSecondFactor({ store: getUserStore(), user, code: req.body?.code, recoveryCode: req.body?.recoveryCode, backupSecret: getBackupSecret(), now: now() });
    if (!check.ok) { wrong(req, res, user, check.missing ? 'enter a code from your authenticator app' : 'that code does not match'); return null; }
    limiter.recordSuccess(req.ip, user.username);
    return getUserStore().get(user.id);
  }

  router.post('/api/me/2fa/disable', asyncHandler(async (req, res) => {
    const user = await confirm(req, res);
    if (!user) return;
    await getUserStore().update(user.id, { totp: null, totpPending: null });
    res.json({ ok: true });
  }));

  router.post('/api/me/2fa/recovery-codes', asyncHandler(async (req, res) => {
    const user = await confirm(req, res);
    if (!user) return;
    const { codes, hashes } = issueRecovery();
    await getUserStore().update(user.id, { totp: { ...user.totp, recoveryHashes: hashes } });
    res.json({ ok: true, recoveryCodes: codes });
  }));

  return router;
}
