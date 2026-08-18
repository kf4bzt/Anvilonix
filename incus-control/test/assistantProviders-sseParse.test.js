import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSSELines } from '../lib/assistantProviders/sseParse.js';
import { streamOf } from './_sse.js';

test('parseSSELines yields the data: payload of each blank-line-delimited frame', async () => {
  const body = streamOf(['data: {"a":1}\n\n', 'data: {"a":2}\n\n']);
  const frames = [];
  for await (const f of parseSSELines(body)) frames.push(f);
  assert.deepEqual(frames, ['{"a":1}', '{"a":2}']);
});

test('a frame is correctly reassembled even when split across multiple stream chunks', async () => {
  const body = streamOf(['data: {"a"', ':1}\n', '\n', 'data: {"a":2}\n\n']);
  const frames = [];
  for await (const f of parseSSELines(body)) frames.push(f);
  assert.deepEqual(frames, ['{"a":1}', '{"a":2}']);
});

test('CRLF (\\r\\n\\r\\n) frame separators are handled — Gemini\'s streamGenerateContent uses these, not \\n\\n', async () => {
  const body = streamOf(['data: {"a":1}\r\n\r\n', 'data: {"a":2}\r\n\r\n']);
  const frames = [];
  for await (const f of parseSSELines(body)) frames.push(f);
  assert.deepEqual(frames, ['{"a":1}', '{"a":2}']);
});

test('a CRLF frame separator split across two stream chunks is still reassembled correctly', async () => {
  const body = streamOf(['data: {"a":1}\r', '\n\r\n', 'data: {"a":2}\r\n\r\n']);
  const frames = [];
  for await (const f of parseSSELines(body)) frames.push(f);
  assert.deepEqual(frames, ['{"a":1}', '{"a":2}']);
});

test('a named event: line is ignored — only the data: line is yielded', async () => {
  const body = streamOf(['event: content_block_delta\ndata: {"a":1}\n\n']);
  const frames = [];
  for await (const f of parseSSELines(body)) frames.push(f);
  assert.deepEqual(frames, ['{"a":1}']);
});

test('a frame with no data: line at all is skipped, not yielded as an empty string', async () => {
  const body = streamOf(['event: ping\n\n', 'data: {"a":1}\n\n']);
  const frames = [];
  for await (const f of parseSSELines(body)) frames.push(f);
  assert.deepEqual(frames, ['{"a":1}']);
});

test('a multi-byte UTF-8 character split across two chunks decodes correctly', async () => {
  // "café" — the é is 2 bytes in UTF-8; split the encoded bytes mid-character.
  const bytes = new TextEncoder().encode('data: café\n\n');
  // "data: caf" is 9 bytes; é is 2 bytes (0xC3 0xA9) — slicing at 10 lands exactly
  // between the two bytes of é.
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 10));
      controller.enqueue(bytes.slice(10));
      controller.close();
    },
  });
  const frames = [];
  for await (const f of parseSSELines(body)) frames.push(f);
  assert.deepEqual(frames, ['café']);
});
