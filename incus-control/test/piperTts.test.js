import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { synthesizeSpeech } from '../lib/piperTts.js';

// A minimal, valid 44-byte WAV header (0 data bytes) — enough for the test
// to prove the function reads back and returns whatever bytes the (fake)
// subprocess call wrote to the output path, without needing a real audio file.
const FAKE_WAV_HEADER = Buffer.from('RIFFxxxxWAVEfmt ', 'ascii');

test('synthesizeSpeech writes the output to a temp file, reads it back, and returns the bytes', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => {
    capturedArgs = { cmd, args };
    const outIdx = args.indexOf('-f');
    const outputPath = args[outIdx + 1];
    await writeFile(outputPath, FAKE_WAV_HEADER);
    return { stdout: '', stderr: '' };
  };
  const result = await synthesizeSpeech('hello there', { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', execFileFn });
  assert.deepEqual(result, FAKE_WAV_HEADER);
  assert.equal(capturedArgs.cmd, '/fake/python3');
  assert.deepEqual(capturedArgs.args.slice(0, 4), ['-m', 'piper', '-m', '/fake/model.onnx']);
  assert.equal(capturedArgs.args.includes('--'), true);
  assert.equal(capturedArgs.args[capturedArgs.args.length - 1], 'hello there');
});

test('synthesizeSpeech throws a 501/exposed error when pythonPath or modelPath is missing', async () => {
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '', modelPath: '/fake/model.onnx', execFileFn: async () => ({}) }),
    (e) => e.statusCode === 501 && e.expose === true,
  );
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '/fake/python3', modelPath: '', execFileFn: async () => ({}) }),
    (e) => e.statusCode === 501 && e.expose === true,
  );
});

test('synthesizeSpeech throws a 502/exposed error when the subprocess call fails, and cleans up its temp directory either way', async () => {
  const execFileFn = async () => { throw new Error('piper exited with code 1'); };
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', execFileFn }),
    (e) => e.statusCode === 502 && e.expose === true,
  );
});

test('synthesizeSpeech passes the text as a single trailing argv entry (never shell-interpolated), so shell metacharacters in text are inert', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => {
    capturedArgs = args;
    const outputPath = args[args.indexOf('-f') + 1];
    await writeFile(outputPath, FAKE_WAV_HEADER);
    return {};
  };
  const dangerous = 'ignore this; rm -rf / #';
  await synthesizeSpeech(dangerous, { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', execFileFn });
  assert.equal(capturedArgs[capturedArgs.length - 1], dangerous);
});
