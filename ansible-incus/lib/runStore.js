import { mkdir, readFile, writeFile, appendFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createRunStore(runsDir) {
  const indexPath = join(runsDir, 'index.json');

  let chain = Promise.resolve();
  const withLock = (fn) => {
    const result = chain.then(fn, fn);       // run fn regardless of prior settle
    chain = result.then(() => {}, () => {});  // never let a rejection poison the chain
    return result;
  };

  // Serialize log appends so streamed lines are persisted in emission order
  // (un-serialized appendFile calls can complete out of order under load).
  let appendChain = Promise.resolve();

  async function readIndex() {
    try { return JSON.parse(await readFile(indexPath, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function writeIndex(list) {
    await mkdir(runsDir, { recursive: true });
    // Atomic write: a crash mid-write can't leave a truncated/corrupt index.json.
    const tmp = indexPath + '.tmp';
    await writeFile(tmp, JSON.stringify(list, null, 2) + '\n', 'utf8');
    await rename(tmp, indexPath);
  }

  return {
    create({ type, target, user = null }) {
      return withLock(async () => {
        const run = {
          id: randomUUID(), type, target, user, status: 'running',
          exitCode: null, startedAt: new Date().toISOString(), endedAt: null,
        };
        const list = await readIndex();
        list.unshift(run);
        await writeIndex(list);
        return run;
      });
    },
    appendLog(id, text) {
      const result = appendChain.then(async () => {
        await mkdir(runsDir, { recursive: true });
        await appendFile(join(runsDir, `${id}.log`), text, 'utf8');
      });
      appendChain = result.then(() => {}, () => {});
      return result;
    },
    finish(id, { status, exitCode }) {
      return withLock(async () => {
        const list = await readIndex();
        const run = list.find((r) => r.id === id);
        if (run) {
          run.status = status;
          run.exitCode = exitCode;
          run.endedAt = new Date().toISOString();
          await writeIndex(list);
        }
        return run;
      });
    },
    list() { return readIndex(); },
    readLog(id) { return readFile(join(runsDir, `${id}.log`), 'utf8'); },
  };
}
