// API tokens: for services and scripts (Deploy, the wall display, automation) instead of a
// person's username and password. Each token has a name, a role (viewer, operator or admin)
// and an optional expiry. The token is shown once; only a SHA-256 hash is stored, with the
// first characters kept to recognise it. Format: anx_<12 hex id>_<43 base64url secret>.
//
// A token cannot manage users, tokens, passwords or two-factor sign-in, so a leaked token
// cannot take over accounts. Requests made with a token never receive a session cookie.
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { ROLE_RANK } from '../auth/auth.js';

export const TOKEN_RE = /^anx_([a-f0-9]{12})_([A-Za-z0-9_-]{43})$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/;
export const MAX_TOKENS = 50;
const hash = (secret) => createHash('sha256').update(secret).digest('hex');
const bad = (message) => Object.assign(new Error(message), { statusCode: 400, expose: true });

export function createApiTokenStore(path, { clock = Date.now } = {}) {
  let chain = Promise.resolve();
  async function read() {
    try { const raw = JSON.parse(await readFile(path, 'utf8')); return Array.isArray(raw.tokens) ? raw.tokens : []; }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function write(tokens) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ schemaVersion: 1, tokens }, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, path);
  }
  const serial = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
  const view = (t) => ({ id: t.id, name: t.name, role: t.role, prefix: `anx_${t.id}`, createdAt: t.createdAt, createdBy: t.createdBy, expiresAt: t.expiresAt || null, lastUsedAt: t.lastUsedAt || null });

  return {
    async list() { return (await read()).map(view); },
    create: ({ name, role, expiresInDays, createdBy }) => serial(async () => {
      const n = typeof name === 'string' ? name.trim() : '';
      if (!NAME_RE.test(n)) throw bad('token name: 1 to 48 letters, numbers, spaces, dots, dashes or underscores');
      if (!ROLE_RANK[role]) throw bad('role must be viewer, operator or admin');
      const days = expiresInDays === undefined || expiresInDays === null || expiresInDays === 0 ? null : Number(expiresInDays);
      if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) throw bad('expiry: whole days from 1 to 3650, or none');
      const tokens = await read();
      if (tokens.length >= MAX_TOKENS) throw bad(`at most ${MAX_TOKENS} tokens; revoke one first`);
      if (tokens.some((t) => t.name.toLowerCase() === n.toLowerCase())) throw bad('a token with that name exists');
      const id = randomBytes(6).toString('hex'), secret = randomBytes(32).toString('base64url');
      const now = clock();
      const record = { id, name: n, role, hash: hash(secret), createdAt: new Date(now).toISOString(), createdBy: String(createdBy || ''), expiresAt: days ? new Date(now + days * 86400000).toISOString() : null };
      await write([...tokens, record]);
      return { ...view(record), token: `anx_${id}_${secret}` };
    }),
    revoke: (id) => serial(async () => { const tokens = await read(); if (!tokens.some((t) => t.id === id)) return false; await write(tokens.filter((t) => t.id !== id)); return true; }),
    // The token's record when it is valid and not expired; last use is saved at most every 10 minutes.
    async verify(token) {
      const m = typeof token === 'string' ? TOKEN_RE.exec(token) : null;
      if (!m) return null;
      const t = (await read()).find((x) => x.id === m[1]);
      if (!t) return null;
      const a = Buffer.from(hash(m[2]), 'hex'), b = Buffer.from(t.hash, 'hex');
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      const now = clock();
      if (t.expiresAt && Date.parse(t.expiresAt) <= now) return null;
      if (!t.lastUsedAt || now - Date.parse(t.lastUsedAt) > 600000) {
        void serial(async () => { const tokens = await read(); const x = tokens.find((y) => y.id === t.id); if (x) { x.lastUsedAt = new Date(now).toISOString(); await write(tokens); } }).catch(() => {});
      }
      return view(t);
    },
  };
}

// Paths a token may never use: account and credential management.
export const TOKEN_FORBIDDEN = [/^\/api\/users(\/|$)/, /^\/api\/tokens(\/|$)/, /^\/api\/me\/(password|2fa)(\/|$)/];
