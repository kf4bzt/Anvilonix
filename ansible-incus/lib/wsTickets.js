import { randomBytes } from 'node:crypto';

export function createTicketStore({ ttlMs = 30000 } = {}) {
  const tickets = new Map(); // token -> expiryMs
  return {
    issue() {
      // Sweep expired tickets so the Map can't grow unbounded from unused issues.
      const now = Date.now();
      for (const [tok, exp] of tickets) if (exp <= now) tickets.delete(tok);
      const token = randomBytes(24).toString('hex');
      tickets.set(token, now + ttlMs);
      return token;
    },
    consume(token) {
      const expiry = tickets.get(token);
      if (expiry === undefined) return false;
      tickets.delete(token);
      return Date.now() < expiry;
    },
  };
}
