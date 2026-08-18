import test from 'node:test';
import assert from 'node:assert/strict';
import { textMessage, extractText, extractToolUse } from '../lib/assistantMessages.js';

test('textMessage wraps a plain string into a single text content block', () => {
  assert.deepEqual(textMessage('user', 'hello'), { role: 'user', content: [{ type: 'text', text: 'hello' }] });
  assert.deepEqual(textMessage('assistant', 'hi there'), { role: 'assistant', content: [{ type: 'text', text: 'hi there' }] });
});

test('extractText concatenates all text blocks in a message', () => {
  assert.equal(extractText({ role: 'assistant', content: [{ type: 'text', text: 'hello ' }, { type: 'text', text: 'world' }] }), 'hello world');
});

test('extractText ignores tool_use/tool_result blocks and returns "" if there is no text block at all', () => {
  assert.equal(extractText({ role: 'assistant', content: [{ type: 'tool_use', id: '1', name: 'list_instances', input: {} }] }), '');
  assert.equal(extractText({ role: 'user', content: [] }), '');
});

test('extractText handles a mix of text and tool_use blocks, taking only the text', () => {
  const message = { role: 'assistant', content: [{ type: 'text', text: 'Checking now.' }, { type: 'tool_use', id: '1', name: 'list_instances', input: { server: 's' } }] };
  assert.equal(extractText(message), 'Checking now.');
});

test('extractToolUse returns null when there is no tool_use block', () => {
  assert.equal(extractToolUse({ role: 'assistant', content: [{ type: 'text', text: 'just prose' }] }), null);
  assert.equal(extractToolUse({ role: 'assistant', content: [] }), null);
});

test('extractToolUse returns the single tool_use block when present', () => {
  const toolUse = { type: 'tool_use', id: 'abc', name: 'get_instance', input: { server: 's', instance: 'i' } };
  assert.deepEqual(extractToolUse({ role: 'assistant', content: [{ type: 'text', text: 'Checking.' }, toolUse] }), toolUse);
});

test('extractToolUse takes the first tool_use block when a reply somehow contains more than one', () => {
  const first = { type: 'tool_use', id: 'a', name: 'list_instances', input: {} };
  const second = { type: 'tool_use', id: 'b', name: 'list_networks', input: {} };
  assert.deepEqual(extractToolUse({ role: 'assistant', content: [first, second] }), first);
});
