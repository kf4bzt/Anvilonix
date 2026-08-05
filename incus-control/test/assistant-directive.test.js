import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDirective } from '../lib/assistantDirective.js';

test('no fenced block at all returns the reply unchanged with a null directive', () => {
  const result = parseDirective('Here is a plain answer with no directive.');
  assert.equal(result.directive, null);
  assert.equal(result.visibleText, 'Here is a plain answer with no directive.');
});

test('a valid list_instances read directive is parsed and stripped from the visible text', () => {
  const reply = 'Let me check that for you.\n```jarvis-action\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_instances', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Let me check that for you.');
});

test('a valid get_instance read directive is parsed', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"get_instance","server":"tardis-lab","instance":"myapp"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'get_instance', server: 'tardis-lab', instance: 'myapp' });
  assert.equal(result.visibleText, '');
});

test('a valid create_instance write directive is parsed, with visible prose preserved alongside it', () => {
  const reply = 'I can create that for you — please review the proposal.\n```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"images:debian/12","profiles":["default"]}}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'write', tool: 'create_instance', server: 'tardis-lab', spec: { name: 'myapp', type: 'container', image: 'images:debian/12', profiles: ['default'] } });
  assert.equal(result.visibleText, 'I can create that for you — please review the proposal.');
});

test('a create_instance directive missing both image and imageFingerprint is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container"}}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('an unknown tool name is invalid', () => {
  const reply = '```jarvis-action\n{"type":"read","tool":"delete_everything","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('malformed JSON inside the fence is treated as no directive, and the invalid fence is still stripped from visible text', () => {
  const reply = 'Sure, one moment.\n```jarvis-action\nthis is not valid json {{{\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
  assert.equal(result.visibleText, 'Sure, one moment.');
});

test('a create_instance spec with a non-array profiles field is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","profiles":"default"}}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('a create_instance spec with a non-string element in profiles is invalid', () => {
  const reply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","profiles":[1,2,3]}}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
});

test('a create_instance spec with a non-string cpu or memory field is invalid', () => {
  const cpuReply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","cpu":2}}\n```';
  assert.equal(parseDirective(cpuReply).directive, null);
  const memReply = '```jarvis-action\n{"type":"write","tool":"create_instance","server":"tardis-lab","spec":{"name":"myapp","type":"container","image":"i","memory":512}}\n```';
  assert.equal(parseDirective(memReply).directive, null);
});

test('a fenced ```json block (instead of ```jarvis-action) is still recognized as a valid directive', () => {
  const reply = 'Here you go.\n```json\n{"type":"read","tool":"list_instances","server":"tardis-lab"}\n```';
  const result = parseDirective(reply);
  assert.deepEqual(result.directive, { type: 'read', tool: 'list_instances', server: 'tardis-lab' });
  assert.equal(result.visibleText, 'Here you go.');
});

test('a fenced ```json block whose content does not match a known directive shape is stripped but yields no directive', () => {
  const reply = 'Example config:\n```json\n{"foo":"bar"}\n```';
  const result = parseDirective(reply);
  assert.equal(result.directive, null);
  assert.equal(result.visibleText, 'Example config:');
});
