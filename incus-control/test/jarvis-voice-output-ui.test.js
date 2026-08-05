import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

// Extract stripMarkdownForSpeech's source and evaluate it in isolation — it has
// no DOM/browser API dependency, so this gives real functional coverage rather
// than only checking the source text exists.
function loadStripMarkdownForSpeech() {
  const start = js.indexOf('function stripMarkdownForSpeech');
  const end = js.indexOf('\nconst JARVIS_VOICE_STORAGE_KEY');
  const src = js.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function(`${src}\nreturn stripMarkdownForSpeech;`)();
}

test('the speaker toggle exists in the markup and starts hidden', () => {
  assert.match(html, /id="jarvis-voice-toggle" class="ghost hidden"/);
});

test('speakJarvisReply is inserted into the chat submit handler, before the trimmed-notice push (so notices are never spoken)', () => {
  const pushIdx = js.indexOf('jarvisMessages.push(assistantMsg);');
  const speakIdx = js.indexOf('speakJarvisReply(res.reply);');
  const trimmedIdx = js.indexOf('if (res.trimmed)');
  assert.ok(pushIdx < speakIdx && speakIdx < trimmedIdx, 'expected push -> speak -> trimmed-check order');
});

test('turning the toggle off cancels in-progress speech', () => {
  const fnBody = js.slice(js.indexOf("jarvis-voice-toggle')?.addEventListener('click'"), js.indexOf("jarvis-voice-toggle')?.addEventListener('click'") + 400);
  assert.match(fnBody, /if \(!jarvisVoiceOutputEnabled\) window\.speechSynthesis\?\.cancel\(\);/);
});

test('speechSynthesis support is feature-detected for the toggle\'s visibility', () => {
  assert.match(js, /jarvis-voice-toggle['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled \|\| !window\.speechSynthesis\)/);
});

test('CSS for the active toggle state exists, reusing --primary', () => {
  assert.match(css, /#jarvis-voice-toggle\.active\{color:var\(--primary\)\}/);
});

test('stripMarkdownForSpeech: plain prose passes through with bold/code markers stripped', () => {
  const strip = loadStripMarkdownForSpeech();
  assert.equal(strip('**gitlab-runner** is using `875 MB`.'), 'gitlab-runner is using 875 MB.');
});

test('stripMarkdownForSpeech: bullet lists lose their markers and join as sentences', () => {
  const strip = loadStripMarkdownForSpeech();
  assert.equal(strip('- point one\n- point two'), 'point one. point two');
});

test('stripMarkdownForSpeech: a pipe table is replaced with a short spoken note, not read cell-by-cell', () => {
  const strip = loadStripMarkdownForSpeech();
  const table = 'Here you go:\n\n| Name | Status |\n|------|--------|\n| gitlab-runner | Running |\n\nDone.';
  const result = strip(table);
  assert.match(result, /See the table above\./);
  assert.doesNotMatch(result, /gitlab-runner/);
});

test('stripMarkdownForSpeech: heading markers (#, ##, ###) are stripped, only the heading text is spoken', () => {
  const strip = loadStripMarkdownForSpeech();
  assert.equal(strip('### Instance Details'), 'Instance Details');
  assert.equal(strip('# Title\n## Subtitle'), 'Title. Subtitle');
});
