import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

test('the mic button and voice note element exist in the markup, mic starts hidden', () => {
  assert.match(html, /id="jarvis-mic" class="ghost hidden"/);
  assert.match(html, /id="jarvis-voice-note"/);
});

test('SpeechRecognition is feature-detected, not assumed present', () => {
  assert.match(js, /window\.SpeechRecognition \|\| window\.webkitSpeechRecognition \|\| null/);
});

test('the mic button is gated on both assistantEnabled and SpeechRecognition support', () => {
  assert.match(js, /jarvis-mic['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled \|\| !jarvisRecognition\)/);
});

test('starting to listen cancels any in-progress speech (browser or server voice) first', () => {
  const fnBody = js.slice(js.indexOf("$('#jarvis-mic')?.addEventListener"), js.indexOf("$('#jarvis-mic')?.addEventListener") + 400);
  assert.match(fnBody, /stopJarvisSpeech\(\)/);
});

test('a recognized transcript is appended to the input value, not overwritten, and never auto-submits the form', () => {
  const fnBody = js.slice(js.indexOf("addEventListener('result'"), js.indexOf("addEventListener('result'") + 400);
  assert.match(fnBody, /existing \? `\$\{existing\} \$\{transcript\}` : transcript/);
  assert.doesNotMatch(fnBody, /requestSubmit|\.submit\(\)/);
});

test('recognition errors surface as an inline note, not a blocking alert', () => {
  assert.doesNotMatch(js.slice(js.indexOf("addEventListener('error'", js.indexOf('jarvisRecognition')), js.indexOf("addEventListener('error'", js.indexOf('jarvisRecognition')) + 400), /alert\(/);
});
