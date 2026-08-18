export function createDashboardSnapshotCache({
  generate,
  ttlMs = 10000,
  clock = () => Date.now(),
} = {}) {
  const values = new Map();
  const inFlight = new Map();
  const serverEpochs = new Map();
  let globalEpoch = 0;

  const serverEpoch = (serverId) => serverEpochs.get(serverId) || 0;

  function elapsed(startedAt) {
    return Math.max(0, clock() - startedAt);
  }

  return {
    async get(serverId, { force = false } = {}) {
      const startedAt = clock();
      const active = inFlight.get(serverId);
      if (active) {
        const value = await active;
        return { value, status: 'coalesced', durationMs: elapsed(startedAt) };
      }

      const cached = values.get(serverId);
      if (!force && cached && startedAt - cached.generatedAt < ttlMs) {
        return { value: cached.value, status: 'hit', durationMs: elapsed(startedAt) };
      }

      let generation;
      const generationServerEpoch = serverEpoch(serverId);
      const generationGlobalEpoch = globalEpoch;
      try {
        generation = Promise.resolve(generate(serverId));
      } catch (error) {
        generation = Promise.reject(error);
      }

      let tracked;
      tracked = generation
        .then((value) => {
          if (serverEpoch(serverId) === generationServerEpoch && globalEpoch === generationGlobalEpoch) {
            values.set(serverId, { value, generatedAt: clock() });
          }
          return value;
        })
        .finally(() => {
          if (inFlight.get(serverId) === tracked) inFlight.delete(serverId);
        });
      inFlight.set(serverId, tracked);

      const value = await tracked;
      return { value, status: 'generated', durationMs: elapsed(startedAt) };
    },

    invalidate(serverId) {
      values.delete(serverId);
      serverEpochs.set(serverId, serverEpoch(serverId) + 1);
      inFlight.delete(serverId);
    },

    clear() {
      values.clear();
      globalEpoch += 1;
      inFlight.clear();
    },
  };
}
