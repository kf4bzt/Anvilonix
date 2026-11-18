// Runs `ansible-playbook` one at a time and keeps the most recent runs with their logs.
// Adapted from ansible-incus/lib/runner.js and runStore.js: spawn without a shell, split
// output into lines, persist them in order, and record how each run ended.
import { spawn as realSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, appendFile, rename, rm } from 'node:fs/promises';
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
  async function start({ kind, target, user = null, cmd, args, env = {}, cwd, secrets = [], timeoutMs = 600000 }) {
    if (active) throw Object.assign(new Error('another host run is in progress; try again when it finishes'), { status: 409 });
    const run = { id: randomUUID(), kind, target, user, status: 'running', exitCode: null, startedAt: iso(), endedAt: null };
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
      const final = await update(run.id, { status, exitCode, endedAt: iso() });
      active = null;
      resolveDone(final);
    };

    let child;
    try {
      child = spawnFn(cmd, args, { cwd, env: { ...process.env, ...env } });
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

  return {
    start,
    recover,
    busy: () => !!active,
    list: () => locked(readIndex),
    async log(id) {
      if (!RUN_ID.test(id)) return null;
      await appendChain;
      try { return await readFile(join(dir, `${id}.log`), 'utf8'); } catch { return null; }
    },
  };
}
