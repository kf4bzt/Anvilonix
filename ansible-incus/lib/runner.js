import { spawn as realSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createLineSplitter } from './lineSplitter.js';

export function createRunner({ spawn = realSpawn, store }) {
  const emitter = new EventEmitter();
  const active = new Map();        // runId -> { child, target }
  const activeTargets = new Set(); // target strings currently running

  async function start({ type, target, cmd, args, env = {}, user = null }) {
    if (activeTargets.has(target)) throw new Error('already running');
    const run = await store.create({ type, target, user });
    activeTargets.add(target);

    let child;
    try {
      child = spawn(cmd, args, { env: { ...process.env, ...env } });
    } catch (err) {
      activeTargets.delete(target);
      await store.finish(run.id, { status: 'failed', exitCode: null });
      throw err;
    }
    active.set(run.id, { child, target });

    const wire = (stream, src) => {
      const splitter = createLineSplitter((line) => {
        store.appendLog(run.id, line + '\n');
        emitter.emit('line', { runId: run.id, stream, line });
      });
      src?.on('data', (d) => splitter.push(d.toString()));
      return splitter;
    };
    const outSplit = wire('stdout', child.stdout);
    const errSplit = wire('stderr', child.stderr);

    child.on('error', (err) => {
      store.appendLog(run.id, `[spawn error] ${err.message}\n`);
    });
    child.on('close', async (code, signal) => {
      outSplit.flush();
      errSplit.flush();
      active.delete(run.id);
      activeTargets.delete(target);
      const status = signal ? 'cancelled' : code === 0 ? 'success' : 'failed';
      await store.finish(run.id, { status, exitCode: code });
      emitter.emit('status', { runId: run.id, status, exitCode: code });
    });

    return run;
  }

  function cancel(id) {
    const entry = active.get(id);
    if (!entry) return false;
    entry.child.kill('SIGTERM');
    return true;
  }

  return {
    start,
    cancel,
    on: emitter.on.bind(emitter),
    once: emitter.once.bind(emitter),
    off: emitter.off.bind(emitter),
  };
}
