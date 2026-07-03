import { randomBytes } from 'node:crypto';

export function createTicketStore({ ttlMs = 30000 } = {}) {
  const tickets = new Map(); // token -> expiryMs
  return {
    issue() {
      const token = randomBytes(24).toString('hex');
      tickets.set(token, Date.now() + ttlMs);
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
