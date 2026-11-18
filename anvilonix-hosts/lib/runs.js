// Runs `ansible-playbook` one at a time and keeps the most recent runs with their logs.
// Adapted from ansible-incus/lib/runner.js and runStore.js: spawn without a shell, split
// output into lines, persist them in order, and record how each run ended.
import { spawn as realSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, appendFile, rename, rm, open } from 'node:fs/promises';
import { join } from 'node:path';
import { createLineSplitter } from './lineSplitter.js';
import { redactSecrets } from './redact.js';

const RUN_ID = /^[0-9a-f-]{36}$/;

export function createRuns({ dir, spawnFn = realSpawn, clock = Date.now, keep = 50 }) {
  const indexPath = join(dir, 'index.json');
  let active = null;
  let chain = Promise.resolve();
  const locked = (fn) => {
    const result = chain.then(fn, fn);
    chain = result.then(() => {}, () => {});
    return result;
  };
  let appendChain = Promise.resolve();
  const iso = () => new Date(clock()).toISOString();

  async function readIndex() {
    try { return JSON.parse(await readFile(indexPath, 'utf8')); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function writeIndex(list) {
    await mkdir(dir, { recursive: true });
    await writeFile(`${indexPath}.tmp`, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
    await rename(`${indexPath}.tmp`, indexPath);
  }
  function appendLog(id, text) {
    const result = appendChain.then(async () => {
      await mkdir(dir, { recursive: true });
      await appendFile(join(dir, `${id}.log`), text, { mode: 0o600 });
    });
    appendChain = result.then(() => {}, () => {});
    return result;
  }
  const update = (id, fields) => locked(async () => {
    const list = await readIndex();
    const run = list.find((r) => r.id === id);
    if (run) { Object.assign(run, fields); await writeIndex(list); }
    return run;
  });

  // A run still marked "running" when the service starts was cut off by a restart.
  async function recover() {
    await locked(async () => {
      const list = await readIndex();
      let changed = false;
      for (const run of list) if (run.status === 'running') { run.status = 'interrupted'; run.endedAt = iso(); changed = true; }
      if (changed) await writeIndex(list);
    });
  }

  // Starts a run unless one is active. Resolves with the run record once it has started;
  // `done` resolves with the final record.
  // `fields` adds kind-specific details (for example the members of an update) to the record;
  // `finalStatus(status, record)` lets the kind refine how the run ended; `argsFor(id)`
  // builds arguments that need the run id.
  async function start({ kind, target, user = null, cmd, args, env = {}, cwd, secrets = [], timeoutMs = 600000, fields = {}, finalStatus = async (status) => status, argsFor = null }) {
    if (active) throw Object.assign(new Error('another host run is in progress; try again when it finishes'), { status: 409 });
    const run = { ...fields, id: randomUUID(), kind, target, user, status: 'running', exitCode: null, startedAt: iso(), endedAt: null };
    active = run;
    const dropped = await locked(async () => {
      const list = [run, ...(await readIndex())];
      await writeIndex(list.slice(0, keep));
      return list.slice(keep);
    });
    for (const old of dropped) await rm(join(dir, `${old.id}.log`), { force: true });

    let resolveDone;
    const done = new Promise((resolve) => { resolveDone = resolve; });
    const finish = async (status, exitCode) => {
      await appendChain;
      await rm(stopFile(run.id), { force: true });
      let refined = status;
      try { refined = await finalStatus(status, { ...active }); } catch { /* keep the process status */ }
      const final = await update(run.id, { status: refined, exitCode, endedAt: iso() });
      active = null;
      resolveDone(final);
    };

    let child;
    try {
      child = spawnFn(cmd, argsFor ? argsFor(run.id) : args, { cwd, env: { ...process.env, ...env } });
    } catch (err) {
      await appendLog(run.id, `[spawn error] ${err.message}\n`);
      await finish('failed', null);
      return { run, done };
    }
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, timeoutMs);
    const wire = (src) => {
      const splitter = createLineSplitter((line) => appendLog(run.id, `${redactSecrets(line, secrets)}\n`));
      src?.on('data', (d) => splitter.push(d.toString()));
      return splitter;
    };
    const out = wire(child.stdout);
    const err = wire(child.stderr);
    let settled = false;
    child.on('error', (e) => {
      appendLog(run.id, `[spawn error] ${e.message}\n`);
      if (!settled) { settled = true; clearTimeout(timer); finish('failed', null); }
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      out.flush();
      err.flush();
      finish(timedOut ? 'timed-out' : signal ? 'cancelled' : code === 0 ? 'success' : 'failed', code);
    });
    return { run, done };
  }

  const stopFile = (id) => join(dir, `${id}.stop`);

  // Asks the active run to stop before its next host. The playbook checks the file
  // between hosts; the host in progress always finishes.
  async function requestStop(id) {
    if (!active || active.id !== id) throw Object.assign(new Error('that run is not in progress'), { status: 409 });
    await mkdir(dir, { recursive: true });
    await writeFile(stopFile(id), '', { mode: 0o600 });
    active.stopRequested = true;
    return update(id, { stopRequested: true });
  }

  // Up to `max` bytes of the log from byte `offset`, for following a run as it goes.
  async function output(id, offset = 0, max = 256 * 1024) {
    if (!RUN_ID.test(id)) return null;
    await appendChain;
    let handle;
    try { handle = await open(join(dir, `${id}.log`), 'r'); } catch { return { text: '', offset: 0 }; }
    try {
      const { size } = await handle.stat();
      const from = Math.min(Math.max(0, offset), size);
      const length = Math.min(max, size - from);
      const buffer = Buffer.alloc(length);
      if (length) await handle.read(buffer, 0, length, from);
      return { text: buffer.toString('utf8'), offset: from + length };
    } finally {
      await handle.close();
    }
  }

  return {
    start,
    recover,
    requestStop,
    stopFile,
    output,
    busy: () => !!active,
    active: () => (active ? { ...active } : null),
    async get(id) { return (await locked(readIndex)).find((r) => r.id === id) || null; },
    list: () => locked(readIndex),
    async log(id) {
      if (!RUN_ID.test(id)) return null;
      await appendChain;
      try { return await readFile(join(dir, `${id}.log`), 'utf8'); } catch { return null; }
    },
  };
}
