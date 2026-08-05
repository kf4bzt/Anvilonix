import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTicketStore } from '../lib/wsTickets.js';

test('issue → consume returns the bound data exactly once', () => {
  const store = createTicketStore();
  const t = store.issue({ serverId: 's1', name: 'web' });
  assert.deepEqual(store.consume(t), { serverId: 's1', name: 'web' });
  assert.equal(store.consume(t), null); // single-use
});

test('unknown token → null', () => {
  assert.equal(createTicketStore().consume('nope'), null);
});

test('expired ticket → null', () => {
  const store = createTicketStore({ ttlMs: -1 });
  const t = store.issue({ x: 1 });
  assert.equal(store.consume(t), null);
});

test('peek returns the bound data without deleting it', () => {
  const store = createTicketStore();
  const t = store.issue({ serverId: 's1', name: 'web' });
  assert.deepEqual(store.peek(t), { serverId: 's1', name: 'web' });
  assert.deepEqual(store.peek(t), { serverId: 's1', name: 'web' }); // still there
  assert.deepEqual(store.consume(t), { serverId: 's1', name: 'web' }); // still consumable after peeking
});

test('peek on an unknown or expired token → null', () => {
  assert.equal(createTicketStore().peek('nope'), null);
  const store = createTicketStore({ ttlMs: -1 });
  const t = store.issue({ x: 1 });
  assert.equal(store.peek(t), null);
});
