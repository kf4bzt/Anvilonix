import { randomBytes } from 'node:crypto';

export function createTicketStore({ ttlMs = 30000 } = {}) {
  const tickets = new Map(); // token -> { data, exp }
  return {
    issue(data) {
      const now = Date.now();
      for (const [tok, v] of tickets) if (v.exp <= now) tickets.delete(tok);
      const token = randomBytes(24).toString('hex');
      tickets.set(token, { data, exp: now + ttlMs });
      return token;
    },
    peek(token) {
      const entry = tickets.get(token);
      if (!entry) return null;
      return Date.now() < entry.exp ? entry.data : null;
    },
    consume(token) {
      const entry = tickets.get(token);
      if (!entry) return null;
      tickets.delete(token);
      return Date.now() < entry.exp ? entry.data : null;
    },
  };
}
