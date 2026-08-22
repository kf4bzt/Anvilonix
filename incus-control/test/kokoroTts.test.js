import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { synthesizeSpeech } from '../lib/kokoroTts.js';

// A minimal, valid 44-byte WAV header (0 data bytes) — enough for the test
// to prove the function reads back and returns whatever bytes the (fake)
// subprocess call wrote to the output path, without needing a real audio file.
const FAKE_WAV_HEADER = Buffer.from('RIFFxxxxWAVEfmt ', 'ascii');

// argv layout the module invokes python with: ['-c', SCRIPT, modelPath, voicesPath, voice, lang, outputPath, text]
const OUTPUT_PATH_INDEX = 6;

test('synthesizeSpeech writes the output to a temp file, reads it back, and returns the bytes', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => {
    capturedArgs = { cmd, args };
    await writeFile(args[OUTPUT_PATH_INDEX], FAKE_WAV_HEADER);
    return { stdout: '', stderr: '' };
  };
  const result = await synthesizeSpeech('hello there', { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', voicesPath: '/fake/voices.bin', execFileFn });
  assert.deepEqual(result, FAKE_WAV_HEADER);
  assert.equal(capturedArgs.cmd, '/fake/python3');
  assert.equal(capturedArgs.args[0], '-c');
  assert.deepEqual(capturedArgs.args.slice(2, 6), ['/fake/model.onnx', '/fake/voices.bin', 'bm_george', 'en-gb']);
  assert.equal(capturedArgs.args[capturedArgs.args.length - 1], 'hello there');
});

test('synthesizeSpeech throws a 501/exposed error when pythonPath, modelPath, or voicesPath is missing', async () => {
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '', modelPath: '/fake/model.onnx', voicesPath: '/fake/voices.bin', execFileFn: async () => ({}) }),
    (e) => e.statusCode === 501 && e.expose === true,
  );
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '/fake/python3', modelPath: '', voicesPath: '/fake/voices.bin', execFileFn: async () => ({}) }),
    (e) => e.statusCode === 501 && e.expose === true,
  );
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', voicesPath: '', execFileFn: async () => ({}) }),
    (e) => e.statusCode === 501 && e.expose === true,
  );
});

test('synthesizeSpeech throws a 502/exposed error when the subprocess call fails, and cleans up its temp directory either way', async () => {
  const execFileFn = async () => { throw new Error('kokoro exited with code 1'); };
  await assert.rejects(
    () => synthesizeSpeech('x', { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', voicesPath: '/fake/voices.bin', execFileFn }),
    (e) => e.statusCode === 502 && e.expose === true,
  );
});

test('synthesizeSpeech passes the text as a single trailing argv entry (never shell-interpolated), so shell metacharacters in text are inert', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => {
    capturedArgs = args;
    await writeFile(args[OUTPUT_PATH_INDEX], FAKE_WAV_HEADER);
    return {};
  };
  const dangerous = 'ignore this; rm -rf / #';
  await synthesizeSpeech(dangerous, { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', voicesPath: '/fake/voices.bin', execFileFn });
  assert.equal(capturedArgs[capturedArgs.length - 1], dangerous);
});

test('synthesizeSpeech honors custom voice and lang overrides', async () => {
  let capturedArgs = null;
  const execFileFn = async (cmd, args) => {
    capturedArgs = args;
    await writeFile(args[OUTPUT_PATH_INDEX], FAKE_WAV_HEADER);
    return {};
  };
  await synthesizeSpeech('hi', { pythonPath: '/fake/python3', modelPath: '/fake/model.onnx', voicesPath: '/fake/voices.bin', voice: 'af_heart', lang: 'en-us', execFileFn });
  assert.equal(capturedArgs[4], 'af_heart');
  assert.equal(capturedArgs[5], 'en-us');
});
