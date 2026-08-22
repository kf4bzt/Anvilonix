// Synthesizes speech via Kokoro-82M (https://github.com/thewh1teagle/kokoro-onnx,
// MIT wrapper around Apache-2.0 model weights), bundled into this image's own
// Python venv at build time (see Dockerfile). kokoro-onnx's `create()` returns
// raw PCM samples in-process rather than a file, but this still goes through
// a temp WAV file (via soundfile) so synthesizeSpeech(text) keeps returning
// plain WAV bytes regardless of which TTS backend is behind it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const realExecFileAsync = promisify(execFile);
const SYNTHESIS_TIMEOUT_MS = 30000;

// sys.argv only — never string-formatted with the request text, so shell
// metacharacters or Python syntax in `text` can't touch this script's source.
const SYNTH_SCRIPT = `
import sys
from kokoro_onnx import Kokoro
import soundfile as sf

model_path, voices_path, voice, lang, output_path, text = sys.argv[1:7]
kokoro = Kokoro(model_path, voices_path)
samples, sample_rate = kokoro.create(text, voice=voice, speed=1.0, lang=lang)
sf.write(output_path, samples, sample_rate)
`;

export async function synthesizeSpeech(text, {
  pythonPath = process.env.KOKORO_PYTHON,
  modelPath = process.env.KOKORO_MODEL,
  voicesPath = process.env.KOKORO_VOICES,
  voice = process.env.KOKORO_VOICE || 'bm_george',
  lang = process.env.KOKORO_LANG || 'en-gb',
  execFileFn = realExecFileAsync,
} = {}) {
  if (!pythonPath || !modelPath || !voicesPath) {
    const e = new Error('server voice is not configured on this deployment');
    e.statusCode = 501; e.expose = true;
    throw e;
  }
  const dir = await mkdtemp(join(tmpdir(), 'kokoro-'));
  const outputPath = join(dir, 'out.wav');
  try {
    await execFileFn(pythonPath, ['-c', SYNTH_SCRIPT, modelPath, voicesPath, voice, lang, outputPath, text], { timeout: SYNTHESIS_TIMEOUT_MS });
    return await readFile(outputPath);
  } catch (err) {
    const e = new Error('speech synthesis failed', { cause: err });
    e.statusCode = 502; e.expose = true;
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
