import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
export const randomToken = () => randomBytes(32).toString('base64url');
export function equal(a,b) { const hash = s => createHash('sha256').update(String(s)).digest(); return timingSafeEqual(hash(a),hash(b)); }
// Codes are opaque, audience-bound, short lived, and atomically consumed.
export function createTickets({clock = Date.now, max = 1000} = {}) {
  const tickets = new Map();
  return {
    issue(app, identity) {
      for (const [key,t] of tickets) if (t.expires <= clock()) tickets.delete(key);
      if (tickets.size >= max) throw new Error('Too many pending sign-ins');
      const code = randomToken(); tickets.set(code,{app,identity,expires:clock()+30000}); return code;
    },
    redeem(code,app) {
      const t = tickets.get(code);
      if (!t || t.expires <= clock() || t.app !== app) return null;
      tickets.delete(code); return t.identity;
    },
  };
}
