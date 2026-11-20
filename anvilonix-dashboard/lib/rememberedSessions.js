// "Keep me signed in on this device": remembered sign-ins survive Dashboard restarts and
// updates. Each holds the Control session it signed in with (Control's signed session lasts
// 7 days), so it is stored encrypted with a key derived from the Dashboard's session secret
// (remembered-sessions.json, mode 0600). Every request still checks the user with Control, so
// a demoted or deleted user is signed out at once; signing out forgets the session.
import {readFile, writeFile, rename, mkdir} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {createCipheriv, createDecipheriv, randomBytes, scryptSync} from 'node:crypto';

export const REMEMBER_MS = 7 * 86400000;
const MAX = 500;

export function createRememberedSessions(dataDir, {secret, clock = Date.now}) {
  const file = join(dataDir, 'remembered-sessions.json');
  const key = scryptSync(String(secret), 'anvilonix-dashboard-remembered-v1', 32);
  let chain = Promise.resolve();
  const seal = (value) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv); const data = Buffer.concat([c.update(JSON.stringify(value)), c.final()]); return {v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64')}; };
  const open = (box) => { const d = createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64')); d.setAuthTag(Buffer.from(box.tag, 'base64')); return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8')); };
  return {
    // [{id, user, cookies, expires}] still valid. A changed session secret reads as none.
    async load() {
      try { const list = open(JSON.parse(await readFile(file, 'utf8'))); return Array.isArray(list) ? list.filter((s) => s && typeof s.id === 'string' && s.expires > clock()) : []; }
      catch { return []; }
    },
    save(list) {
      const keep = list.filter((s) => s.expires > clock()).slice(-MAX);
      chain = chain.then(async () => {
        await mkdir(dirname(file), {recursive: true});
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, JSON.stringify(seal(keep)), {mode: 0o600});
        await rename(tmp, file);
      }).catch(() => {});
      return chain;
    },
  };
}
