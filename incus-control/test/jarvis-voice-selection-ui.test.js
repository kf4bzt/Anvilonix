import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');

function loadPickBestJarvisVoice() {
  const start = js.indexOf('const JARVIS_VOICE_STORAGE_KEY');
  const end = js.indexOf('\nlet jarvisVoices');
  const src = js.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function(`${src}\nreturn pickBestJarvisVoice;`)();
}

test('the voice dropdown exists in the markup and starts hidden', () => {
  assert.match(html, /id="jarvis-voice-select" class="ghost hidden"/);
});

test('voices are loaded both immediately and via voiceschanged, to handle async voice-list loading', () => {
  assert.match(js, /window\.speechSynthesis\.addEventListener\('voiceschanged', populateJarvisVoiceSelect\)/);
});

test('a stored voice preference is written to and read from localStorage under the established key-naming convention', () => {
  assert.match(js, /localStorage\.getItem\(JARVIS_VOICE_STORAGE_KEY\)/);
  assert.match(js, /localStorage\.setItem\(JARVIS_VOICE_STORAGE_KEY, jarvisSelectedVoiceUri\)/);
  assert.match(js, /const JARVIS_VOICE_STORAGE_KEY = 'incus-control\.jarvis\.voiceUri';/);
});

test('speakJarvisReply applies the resolved voice with a lowered pitch and slightly slower rate', () => {
  const fnBody = js.slice(js.indexOf('function speakJarvisReply'), js.indexOf('function speakJarvisReply') + 1200);
  assert.match(fnBody, /utterance\.voice = voice/);
  assert.match(fnBody, /utterance\.pitch = 0\.85/);
  assert.match(fnBody, /utterance\.rate = 0\.95/);
});

test('CSS for the dropdown exists', () => {
  assert.match(css, /#jarvis-voice-select\{/);
});

test('pickBestJarvisVoice: prefers a named match (e.g. Daniel) over everything else', () => {
  const pick = loadPickBestJarvisVoice();
  const voices = [
    { name: 'Microsoft Zira - English (United States)', lang: 'en-US', default: true, voiceURI: 'zira' },
    { name: 'Daniel', lang: 'en-GB', default: false, voiceURI: 'daniel' },
  ];
  assert.equal(pick(voices).voiceURI, 'daniel');
});

test('pickBestJarvisVoice: falls back to any en-GB voice when no preferred name matches', () => {
  const pick = loadPickBestJarvisVoice();
  const voices = [
    { name: 'Microsoft Zira - English (United States)', lang: 'en-US', default: true, voiceURI: 'zira' },
    { name: 'Some UK Voice', lang: 'en-GB', default: false, voiceURI: 'uk-voice' },
  ];
  assert.equal(pick(voices).voiceURI, 'uk-voice');
});

test('pickBestJarvisVoice: falls back to a name containing "male" (not "female") when nothing else matches', () => {
  const pick = loadPickBestJarvisVoice();
  const voices = [
    { name: 'Generic Female Voice', lang: 'en-US', default: false, voiceURI: 'female' },
    { name: 'Generic Male Voice', lang: 'en-US', default: false, voiceURI: 'male' },
  ];
  assert.equal(pick(voices).voiceURI, 'male');
});

test('pickBestJarvisVoice: falls back to the marked default voice, then the first voice, when nothing else matches', () => {
  const pick = loadPickBestJarvisVoice();
  const voices = [
    { name: 'Voice A', lang: 'fr-FR', default: false, voiceURI: 'a' },
    { name: 'Voice B', lang: 'de-DE', default: true, voiceURI: 'b' },
  ];
  assert.equal(pick(voices).voiceURI, 'b');
  assert.equal(pick([{ name: 'Only One', lang: 'ja-JP', default: false, voiceURI: 'only' }]).voiceURI, 'only');
});

test('pickBestJarvisVoice: returns null for an empty or invalid voice list', () => {
  const pick = loadPickBestJarvisVoice();
  assert.equal(pick([]), null);
  assert.equal(pick(null), null);
});
