// Second-factor checks shared by sign-in and the account routes. A user's two-factor state:
//   totp: {enabled, secretEnc, lastStep, recoveryHashes, enabledAt}
// The secret is encrypted with BACKUP_SECRET; recovery codes are stored as SHA-256 hashes.
import { decryptSecret } from './secretBox.js';
import { verifyTotp, matchRecoveryCode } from './totp.js';

export const twoFactorEnabled = (user) => !!user?.totp?.enabled;

// Checks a 6-digit code or a recovery code and records its use (the code's time step, or
// removes the recovery code). Returns {ok, method, recoveryCodesLeft}.
export async function checkSecondFactor({ store, user, code, recoveryCode, backupSecret, now = Date.now() }) {
  const t = user.totp;
  if (!t?.enabled) return { ok: true, method: 'none' };
  if (typeof code === 'string' && code) {
    let secret;
    try { secret = decryptSecret(t.secretEnc, backupSecret).secret; }
    catch { throw Object.assign(new Error('two-factor sign-in needs the BACKUP_SECRET it was set up with'), { statusCode: 503, expose: true }); }
    const matched = verifyTotp(secret, code.trim(), { now, lastStep: t.lastStep ?? -1 });
    if (matched === null) return { ok: false };
    await store.update(user.id, { totp: { ...t, lastStep: matched } });
    return { ok: true, method: 'code' };
  }
  if (typeof recoveryCode === 'string' && recoveryCode) {
    const i = matchRecoveryCode(recoveryCode, t.recoveryHashes);
    if (i < 0) return { ok: false };
    const recoveryHashes = t.recoveryHashes.filter((_, n) => n !== i);
    await store.update(user.id, { totp: { ...t, recoveryHashes } });
    return { ok: true, method: 'recovery', recoveryCodesLeft: recoveryHashes.length };
  }
  return { ok: false, missing: true };
}
