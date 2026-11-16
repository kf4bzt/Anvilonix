import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogBuffer, filterLog } from '../public/workspace/log-buffer.js';

test('captured log tail is bounded and replacing a source clears prior output', () => {
    const buffer = createLogBuffer(12);
    buffer.append('old prefix: '); buffer.append('new output line');
    assert.equal(buffer.text, ' output line'); assert.equal(buffer.truncated, true);
    buffer.replace('new source'); assert.equal(buffer.text, 'new source'); assert.equal(buffer.truncated, false);
});
test('ANSI color and OSC sequences split across frames cannot leak into visible output', () => {
    const buffer = createLogBuffer();
    buffer.append('prefix \x1b[3'); assert.equal(buffer.text, 'prefix ');
    buffer.append('1mred\x1b[0m \x1b]8;;https://private.example');
    buffer.append('\x1b'); buffer.append('\\link\x1b]8;;\x07 end');
    assert.equal(buffer.text, 'prefix red link end');
    assert.ok(!buffer.text.includes('private.example'));
});
test('CRLF across frames normalizes once while tabs and Unicode survive', () => {
    const buffer = createLogBuffer(); buffer.append('one\r'); buffer.append('\ntwo\t✓\x00\x7f\n');
    assert.equal(buffer.text, 'one\ntwo\t✓\n');
});
test('search is case-insensitive literal line filtering and preserves the captured text', () => {
    const text = 'ERROR [disk] full\nnormal\nerror [disk] retry\n';
    assert.equal(filterLog(text, '[DISK]'), 'ERROR [disk] full\nerror [disk] retry');
    assert.equal(filterLog(text, '*'), ''); assert.equal(filterLog(text, ''), text);
});
