export function createDashboardPoller({
  refresh,
  shouldPoll,
  isHidden,
  schedule,
  cancel,
  now,
  successMs = 10_000,
  maxBackoffMs = 60_000,
}) {
  let running = false;
  let timerHandle = null;
  let controller = null;
  let inFlight = null;
  let failureCount = 0;
  let lastSuccessAt = null;
  let lifecycle = 0;
  let pendingForceRefresh = false;

  const pollingAllowed = () => running && !isHidden() && shouldPoll();

  function clearTimer() {
    if (timerHandle === null) return;
    cancel(timerHandle);
    timerHandle = null;
  }

  function scheduleNext(delay) {
    clearTimer();
    if (!pollingAllowed()) return;
    timerHandle = schedule(() => {
      timerHandle = null;
      run(false);
    }, delay);
  }

  async function run(force) {
    if (!pollingAllowed() || inFlight) return;
    const runLifecycle = lifecycle;
    controller = new AbortController();
    const activeController = controller;
    const operation = (async () => {
      try {
        const generatedAt = await refresh({ force, signal: activeController.signal });
        if (!running || runLifecycle !== lifecycle) return;
        const generatedTime = Date.parse(generatedAt);
        lastSuccessAt = Number.isFinite(generatedTime) ? generatedTime : now();
        failureCount = 0;
      } catch {
        if (!running || runLifecycle !== lifecycle || activeController.signal.aborted) return;
        failureCount += 1;
      } finally {
        if (inFlight === operation) inFlight = null;
        if (controller === activeController) controller = null;
        if (pendingForceRefresh) {
          pendingForceRefresh = false;
          if (pollingAllowed()) run(true);
        } else if (running && runLifecycle === lifecycle) {
          const delay = failureCount === 0
            ? successMs
            : Math.min(maxBackoffMs, successMs * (2 ** Math.max(0, failureCount - 1)));
          scheduleNext(delay);
        }
      }
    })();
    inFlight = operation;
  }

  function poke({ force = false } = {}) {
    clearTimer();
    if (!pollingAllowed()) return;
    if (inFlight) {
      if (force) pendingForceRefresh = true;
      return;
    }
    const stale = lastSuccessAt === null || now() - lastSuccessAt >= successMs;
    if (force || stale) {
      run(force);
      return;
    }
    scheduleNext(Math.max(0, successMs - (now() - lastSuccessAt)));
  }

  return {
    start() {
      if (running) return;
      running = true;
      lifecycle += 1;
      poke();
    },
    stop() {
      if (!running && !inFlight && timerHandle === null) return;
      running = false;
      lifecycle += 1;
      clearTimer();
      pendingForceRefresh = false;
      controller?.abort();
    },
    poke,
    state() {
      return {
        running,
        timerActive: timerHandle !== null,
        inFlight: inFlight !== null,
        failureCount,
        lastSuccessAt,
      };
    },
  };
}
