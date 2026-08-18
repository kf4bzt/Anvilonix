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
  let inFlightLifecycle = null;
  let failureCount = 0;
  let lastSuccessAt = null;
  let lifecycle = 0;
  let pendingRefresh = null;

  const pollingAllowed = () => running && !isHidden() && shouldPoll();
  const refreshAllowed = (force) => running && !isHidden() && (force || shouldPoll());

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

  function queueRefresh(force) {
    if (!pendingRefresh || pendingRefresh.lifecycle !== lifecycle) {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      promise.catch(() => {});
      pendingRefresh = { force, lifecycle, promise, resolve, reject };
    } else if (force) {
      pendingRefresh.force = true;
    }
    return pendingRefresh.promise;
  }

  function run(force) {
    if (!refreshAllowed(force)) return Promise.resolve(null);
    if (inFlight) {
      if (inFlightLifecycle === lifecycle) return inFlight;
      return queueRefresh(force);
    }
    const runLifecycle = lifecycle;
    controller = new AbortController();
    const activeController = controller;
    let operation;
    operation = (async () => {
      try {
        const generatedAt = await refresh({ force, signal: activeController.signal });
        if (running && runLifecycle === lifecycle) {
          const generatedTime = Date.parse(generatedAt);
          lastSuccessAt = Number.isFinite(generatedTime) ? generatedTime : now();
          failureCount = 0;
        }
        return generatedAt;
      } catch (error) {
        if (running && runLifecycle === lifecycle && !activeController.signal.aborted) failureCount += 1;
        throw error;
      } finally {
        if (inFlight === operation) inFlight = null;
        if (inFlightLifecycle === runLifecycle) inFlightLifecycle = null;
        if (controller === activeController) controller = null;
        const queued = pendingRefresh;
        let startedQueuedRefresh = false;
        if (queued && queued.lifecycle === lifecycle) {
          pendingRefresh = null;
          if (refreshAllowed(queued.force)) {
            startedQueuedRefresh = true;
            run(queued.force).then(queued.resolve, queued.reject);
          } else {
            queued.resolve(null);
          }
        }
        if (!startedQueuedRefresh && running && runLifecycle === lifecycle) {
          const delay = failureCount === 0
            ? successMs
            : Math.min(maxBackoffMs, successMs * (2 ** Math.max(0, failureCount - 1)));
          scheduleNext(delay);
        }
      }
    })();
    inFlight = operation;
    inFlightLifecycle = runLifecycle;
    operation.catch(() => {});
    return operation;
  }

  function poke({ force = false } = {}) {
    clearTimer();
    if (!refreshAllowed(force)) return Promise.resolve(null);
    if (inFlight) {
      if (inFlightLifecycle === lifecycle) return inFlight;
      return queueRefresh(force);
    }
    const stale = lastSuccessAt === null || now() - lastSuccessAt >= successMs;
    if (force || stale) return run(force);
    scheduleNext(Math.max(0, successMs - (now() - lastSuccessAt)));
    return Promise.resolve(lastSuccessAt);
  }

  return {
    start({ force = false } = {}) {
      if (running) return inFlight || Promise.resolve(lastSuccessAt);
      running = true;
      lifecycle += 1;
      return poke({ force });
    },
    restart({ force = false } = {}) {
      this.stop();
      return this.start({ force });
    },
    stop() {
      if (!running && !inFlight && timerHandle === null) return;
      running = false;
      lifecycle += 1;
      clearTimer();
      if (pendingRefresh) pendingRefresh.resolve(null);
      pendingRefresh = null;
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
