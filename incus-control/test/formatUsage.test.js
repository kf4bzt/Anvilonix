import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, formatCpuTime } from '../lib/formatUsage.js';

test('formatBytes: zero/negative/missing -> "0 B"', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(-5), '0 B');
  assert.equal(formatBytes(undefined), '0 B');
});

test('formatBytes: picks the right unit and rounds appropriately', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(536870912), '512.0 MiB');
  assert.equal(formatBytes(1073741824), '1.0 GiB');
});

test('formatCpuTime: zero/negative/missing -> "0s of CPU time"', () => {
  assert.equal(formatCpuTime(0), '0s of CPU time');
  assert.equal(formatCpuTime(-5), '0s of CPU time');
  assert.equal(formatCpuTime(undefined), '0s of CPU time');
});

test('formatCpuTime: formats seconds, minutes, and hours, labeled as cumulative', () => {
  assert.equal(formatCpuTime(45e9), '45s of CPU time (cumulative since start)');
  assert.equal(formatCpuTime(125e9), '2m of CPU time (cumulative since start)');
  assert.equal(formatCpuTime(8100e9), '2h 15m of CPU time (cumulative since start)');
});
