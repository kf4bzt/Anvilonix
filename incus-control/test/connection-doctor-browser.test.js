import test from 'node:test';
import assert from 'node:assert/strict';
import { probeConsoleWebSocket } from '../public/connectionDoctor.js';
class FakeSocket {
  static latest;
  constructor(url) { this.url = url; FakeSocket.latest = this; queueMicrotask(() => this.onopen?.()); }
  send(data) { this.sent = JSON.parse(data); }
  close() { this.onclose?.(); }
}
test('a handshake alone or wrong reply cannot pass a bidirectional check', async () => {
  const checking = probeConsoleWebSocket({ origin: 'https://example.test', ticket: 'SECRET', WebSocketCtor: FakeSocket, timeoutMs: 10 });
  await new Promise(resolve => setImmediate(resolve));
  const socket = FakeSocket.latest;
  assert.ok(socket.url.startsWith('wss://example.test/console?'));
  socket.onmessage({ data: JSON.stringify({ type: 'connection-doctor-pong', nonce: 'wrong' }) });
  const result = await checking;
  assert.equal(result.status, 'failed');
  assert.ok(!JSON.stringify(result).includes('SECRET'));
});
test('matching replies pass and cancellation closes the temporary connection', async () => {
  const checking = probeConsoleWebSocket({ origin: 'http://example.test', ticket: 'SECRET', WebSocketCtor: FakeSocket, timeoutMs: 1000 });
  await new Promise(resolve => setImmediate(resolve));
  const socket = FakeSocket.latest;
  socket.onmessage({ data: JSON.stringify({ type: 'connection-doctor-pong', nonce: socket.sent.nonce }) });
  assert.equal((await checking).status, 'passed');
  const controller = new AbortController();
  const cancelled = probeConsoleWebSocket({ origin: 'http://example.test', ticket: 'SECRET', WebSocketCtor: FakeSocket, signal: controller.signal });
  controller.abort();
  assert.equal((await cancelled).status, 'skipped');
});
