import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTicketStore } from '../lib/wsTickets.js';

test('issue then consume once', () => {
  const t = createTicketStore();
  const tok = t.issue();
  assert.equal(t.consume(tok), true);
  assert.equal(t.consume(tok), false); // single-use
});

test('unknown token is rejected', () => {
  assert.equal(createTicketStore().consume('nope'), false);
});

test('expired token is rejected', async () => {
  const t = createTicketStore({ ttlMs: 5 });
  const tok = t.issue();
  await sleep(20);
  assert.equal(t.consume(tok), false);
});
