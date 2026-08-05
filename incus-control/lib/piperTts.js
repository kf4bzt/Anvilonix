// Synthesizes speech via Piper TTS (https://github.com/OHF-Voice/piper1-gpl,
// GPL-3.0), bundled into this image's own Python venv at build time (see
// Dockerfile). Piper's `-f <path>` flag is the ONLY verified-working way
// to get a real, browser-playable WAV file out of it — `--output-raw`
// produces headerless PCM, and omitting `-f` does not reliably stream a
// valid WAV to stdout. So this writes to a temp file and reads it back.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const realExecFileAsync = promisify(execFile);
const SYNTHESIS_TIMEOUT_MS = 30000;

export async function synthesizeSpeech(text, { pythonPath = process.env.PIPER_PYTHON, modelPath = process.env.PIPER_MODEL, execFileFn = realExecFileAsync } = {}) {
  if (!pythonPath || !modelPath) {
    const e = new Error('server voice is not configured on this deployment');
    e.statusCode = 501; e.expose = true;
    throw e;
  }
  const dir = await mkdtemp(join(tmpdir(), 'piper-'));
  const outputPath = join(dir, 'out.wav');
  try {
    await execFileFn(pythonPath, ['-m', 'piper', '-m', modelPath, '-f', outputPath, '--', text], { timeout: SYNTHESIS_TIMEOUT_MS });
    return await readFile(outputPath);
  } catch (err) {
    const e = new Error('speech synthesis failed', { cause: err });
    e.statusCode = 502; e.expose = true;
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
