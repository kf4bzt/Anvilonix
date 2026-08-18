import test from 'node:test';
import assert from 'node:assert/strict';
import { createDashboardPoller } from '../public/dashboardPoller.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fakeTimers() {
  let nextHandle = 1;
  const timers = new Map();
  return {
    schedule(fn, delay) {
      const handle = nextHandle++;
      timers.set(handle, { fn, delay });
      return handle;
    },
    cancel(handle) { timers.delete(handle); },
    delays() { return [...timers.values()].map(({ delay }) => delay); },
    runNext() {
      const entry = timers.entries().next().value;
      assert.ok(entry, 'expected a scheduled timer');
      const [handle, timer] = entry;
      timers.delete(handle);
      timer.fn();
    },
  };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

test('never overlaps dashboard refreshes', async () => {
  const timers = fakeTimers();
  const first = deferred();
  const calls = [];
  const poller = createDashboardPoller({
    refresh: (options) => { calls.push(options); return first.promise; },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 10_000,
  });

  poller.start();
  poller.poke();

  assert.equal(calls.length, 1);
  assert.equal(poller.state().inFlight, true);
  first.resolve(new Date(10_000).toISOString());
  await settle();
  assert.deepEqual(timers.delays(), [10_000]);
});

test('pauses while the document is hidden and resumes when poked', () => {
  const timers = fakeTimers();
  let hidden = true;
  let calls = 0;
  const poller = createDashboardPoller({
    refresh: async () => { calls += 1; return new Date(0).toISOString(); },
    shouldPoll: () => true,
    isHidden: () => hidden,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 10_000,
  });

  poller.start();
  assert.equal(calls, 0);
  assert.deepEqual(timers.delays(), []);

  hidden = false;
  poller.poke();
  assert.equal(calls, 1);
});

test('pauses outside pollable workspaces and resumes when poked', () => {
  const timers = fakeTimers();
  let allowed = false;
  let calls = 0;
  const poller = createDashboardPoller({
    refresh: async () => { calls += 1; return new Date(0).toISOString(); },
    shouldPoll: () => allowed,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 10_000,
  });

  poller.start();
  poller.poke();
  assert.equal(calls, 0);

  allowed = true;
  poller.poke();
  assert.equal(calls, 1);
});

test('poke refreshes immediately when the last snapshot is stale', async () => {
  const timers = fakeTimers();
  let time = 5_000;
  let calls = 0;
  const poller = createDashboardPoller({
    refresh: async () => { calls += 1; return new Date(0).toISOString(); },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => time,
  });

  poller.start();
  await settle();
  assert.equal(calls, 1);

  time = 9_999;
  poller.poke();
  assert.equal(calls, 1);
  assert.deepEqual(timers.delays(), [1]);

  time = 10_000;
  poller.poke();
  assert.equal(calls, 2);
});

test('forced poke bypasses freshness and marks the refresh as forced', async () => {
  const timers = fakeTimers();
  const forces = [];
  const poller = createDashboardPoller({
    refresh: async ({ force }) => { forces.push(force); return new Date(5_000).toISOString(); },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 5_001,
  });

  poller.start();
  await settle();
  poller.poke({ force: true });

  assert.deepEqual(forces, [false, true]);
});

test('forced startup issues exactly one forced refresh', async () => {
  const timers = fakeTimers();
  const calls = [];
  const poller = createDashboardPoller({
    refresh: async (options) => { calls.push(options); return new Date(5_000).toISOString(); },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 5_000,
  });

  await poller.start({ force: true });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].force, true);
});

test('manual force during active automatic polling shares the active refresh', async () => {
  const timers = fakeTimers();
  const request = deferred();
  const calls = [];
  const poller = createDashboardPoller({
    refresh: (options) => { calls.push(options); return request.promise; },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 5_000,
  });

  const automatic = poller.start();
  const manual = poller.poke({ force: true });

  assert.strictEqual(manual, automatic);
  assert.equal(calls.length, 1);
  request.resolve(new Date(5_000).toISOString());
  await manual;
  await settle();
  assert.equal(calls.length, 1);
});

test('forced restart starts exactly one forced replacement after an obsolete refresh settles', async () => {
  const timers = fakeTimers();
  const obsolete = deferred();
  const calls = [];
  const poller = createDashboardPoller({
    refresh: ({ force, signal }) => {
      calls.push({ force, signal });
      return calls.length === 1 ? obsolete.promise : Promise.resolve(new Date(20_000).toISOString());
    },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 20_000,
  });

  poller.start();
  const switched = poller.restart({ force: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);

  obsolete.resolve(new Date(10_000).toISOString());
  await switched;
  await settle();

  assert.equal(calls.length, 2);
  assert.equal(calls[1].force, true);
});

test('backs off through 10, 20, 40, and 60 seconds after failures', async () => {
  const timers = fakeTimers();
  const poller = createDashboardPoller({
    refresh: async () => { throw new Error('offline'); },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 0,
  });

  poller.start();
  for (const expected of [10_000, 20_000, 40_000, 60_000, 60_000]) {
    await settle();
    assert.deepEqual(timers.delays(), [expected]);
    timers.runNext();
  }
});

test('a successful refresh resets failure backoff', async () => {
  const timers = fakeTimers();
  let failuresRemaining = 2;
  const poller = createDashboardPoller({
    refresh: async () => {
      if (failuresRemaining > 0) { failuresRemaining -= 1; throw new Error('offline'); }
      return new Date(30_000).toISOString();
    },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 30_000,
  });

  poller.start();
  await settle();
  timers.runNext();
  await settle();
  assert.deepEqual(timers.delays(), [20_000]);
  timers.runNext();
  await settle();

  assert.equal(poller.state().failureCount, 0);
  assert.deepEqual(timers.delays(), [10_000]);
});

test('stop aborts an active refresh and ignores its eventual settlement', async () => {
  const timers = fakeTimers();
  const request = deferred();
  let signal;
  const poller = createDashboardPoller({
    refresh: (options) => { signal = options.signal; return request.promise; },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 10_000,
  });

  poller.start();
  poller.stop();
  assert.equal(signal.aborted, true);
  assert.deepEqual(timers.delays(), []);

  request.resolve(new Date(10_000).toISOString());
  await settle();
  assert.equal(poller.state().lastSuccessAt, null);
  assert.equal(poller.state().inFlight, false);
  assert.deepEqual(timers.delays(), []);
});

test('a forced refresh after restart waits for the aborted request to settle', async () => {
  const timers = fakeTimers();
  const obsolete = deferred();
  const calls = [];
  const poller = createDashboardPoller({
    refresh: ({ force, signal }) => {
      calls.push({ force, signal });
      return calls.length === 1 ? obsolete.promise : Promise.resolve(new Date(20_000).toISOString());
    },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 20_000,
  });

  poller.start();
  poller.stop();
  poller.start();
  poller.poke({ force: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, true);

  obsolete.resolve(new Date(10_000).toISOString());
  await settle();

  assert.equal(calls.length, 2);
  assert.equal(calls[1].force, true);
});

test('manual forced pokes share one awaitable refresh while automatic polling is paused', async () => {
  const timers = fakeTimers();
  const request = deferred();
  const calls = [];
  const poller = createDashboardPoller({
    refresh: (options) => { calls.push(options); return request.promise; },
    shouldPoll: () => false,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 20_000,
  });

  poller.start();
  const firstClick = poller.poke({ force: true });
  const secondClick = poller.poke({ force: true });

  assert.equal(calls.length, 1);
  assert.ok(firstClick instanceof Promise);
  assert.strictEqual(secondClick, firstClick);

  request.resolve(new Date(20_000).toISOString());
  assert.equal(await firstClick, new Date(20_000).toISOString());
  assert.deepEqual(timers.delays(), []);
});

test('start after stop guarantees a refresh after the aborted request settles', async () => {
  const timers = fakeTimers();
  const obsolete = deferred();
  const calls = [];
  const poller = createDashboardPoller({
    refresh: ({ signal }) => {
      calls.push(signal);
      return calls.length === 1 ? obsolete.promise : Promise.resolve(new Date(20_000).toISOString());
    },
    shouldPoll: () => true,
    isHidden: () => false,
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => 20_000,
  });

  poller.start();
  poller.stop();
  poller.start();
  assert.equal(calls.length, 1);

  obsolete.resolve(new Date(10_000).toISOString());
  await settle();

  assert.equal(calls.length, 2);
  assert.equal(calls[0].aborted, true);
  assert.equal(poller.state().running, true);
  assert.deepEqual(timers.delays(), [10_000]);
});
