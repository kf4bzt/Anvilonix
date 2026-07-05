import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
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

  async function readIndex() {
    try { return JSON.parse(await readFile(indexPath, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  }
  async function writeIndex(list) {
    await mkdir(runsDir, { recursive: true });
    await writeFile(indexPath, JSON.stringify(list, null, 2) + '\n', 'utf8');
  }

  return {
    create({ type, target }) {
      return withLock(async () => {
        const run = {
          id: randomUUID(), type, target, status: 'running',
          exitCode: null, startedAt: new Date().toISOString(), endedAt: null,
        };
        const list = await readIndex();
        list.unshift(run);
        await writeIndex(list);
        return run;
      });
    },
    async appendLog(id, text) {
      await mkdir(runsDir, { recursive: true });
      await appendFile(join(runsDir, `${id}.log`), text, 'utf8');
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
