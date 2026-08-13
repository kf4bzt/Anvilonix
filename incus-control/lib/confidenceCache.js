// In-memory, per-process cache of the last confidence score computed for each server —
// deliberately NOT a periodic job: it is only ever written by the existing routes that
// already compute a fresh score for their own reasons (the confidence API, Fleet Overview,
// Jarvis's get_confidence read tool). /metrics reads whatever is here without triggering
// any computation itself, so a score is present only once something in the app has actually
// evaluated that server since this process started, and may be stale if nothing has.
export function createConfidenceCache(clock = () => Date.now()) {
  const byServerId = new Map();
  return {
    set(serverId, { score, label }) {
      byServerId.set(serverId, { score, label, evaluatedAt: new Date(clock()).toISOString() });
    },
    get(serverId) { return byServerId.get(serverId) || null; },
    all() { return Object.fromEntries(byServerId); },
  };
}
