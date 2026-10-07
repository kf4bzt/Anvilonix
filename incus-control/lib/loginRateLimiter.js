// In-memory failed-login throttle. Two buckets, both counting FAILURES only:
//   - ip+username: stops password guessing against one account from one client, without
//     letting an attacker lock the real user out from elsewhere
//   - ip: stops one client spraying many usernames
// A successful login clears the ip+username bucket. State is per-process and resets on
// restart, which is acceptable for a single-instance homelab app.
export function createLoginRateLimiter({
  maxPerAccount = 5, maxPerIp = 20, windowMs = 15 * 60 * 1000, maxKeys = 10000, now = Date.now,
} = {}) {
  const buckets = new Map(); // key -> { count, resetAt }

  const live = (key) => {
    const b = buckets.get(key);
    if (b && b.resetAt <= now()) { buckets.delete(key); return undefined; }
    return b;
  };
  const accountKey = (ip, username) => `a|${ip}|${String(username || '').trim().toLowerCase()}`;
  const ipKey = (ip) => `i|${ip}`;
  const bump = (key) => {
    const b = live(key);
    if (b) { b.count += 1; return; }
    if (buckets.size >= maxKeys) {
      for (const [k, v] of buckets) if (v.resetAt <= now()) buckets.delete(k);
      if (buckets.size >= maxKeys) buckets.delete(buckets.keys().next().value);
    }
    buckets.set(key, { count: 1, resetAt: now() + windowMs });
  };

  return {
    // -> 0 when allowed, otherwise the number of seconds until the client may retry.
    retryAfterSeconds(ip, username) {
      let until = 0;
      const a = live(accountKey(ip, username));
      if (a && a.count >= maxPerAccount) until = Math.max(until, a.resetAt);
      const i = live(ipKey(ip));
      if (i && i.count >= maxPerIp) until = Math.max(until, i.resetAt);
      return until ? Math.max(1, Math.ceil((until - now()) / 1000)) : 0;
    },
    recordFailure(ip, username) { bump(accountKey(ip, username)); bump(ipKey(ip)); },
    recordSuccess(ip, username) { buckets.delete(accountKey(ip, username)); },
  };
}
