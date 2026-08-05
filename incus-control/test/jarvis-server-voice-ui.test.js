import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the visibility gate no longer depends on window.speechSynthesis (server voice needs neither)', () => {
  assert.match(js, /jarvis-voice-toggle['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled\);/);
  assert.match(js, /jarvis-voice-select['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled\);/);
  assert.doesNotMatch(js, /jarvis-voice-toggle['"]\)\?\.classList\.toggle\('hidden', !assistantEnabled \|\| !window\.speechSynthesis\)/);
});

test('stopJarvisSpeech exists and is used by both the mic-click and toggle-off call sites, replacing the old direct speechSynthesis.cancel() calls there', () => {
  assert.match(js, /function stopJarvisSpeech\(\)/);
  const micFnBody = js.slice(js.indexOf("$('#jarvis-mic')?.addEventListener"), js.indexOf("$('#jarvis-mic')?.addEventListener") + 400);
  assert.match(micFnBody, /stopJarvisSpeech\(\);/);
  const toggleFnBody = js.slice(js.indexOf("jarvis-voice-toggle')?.addEventListener('click'"), js.indexOf("jarvis-voice-toggle')?.addEventListener('click'") + 400);
  assert.match(toggleFnBody, /if \(!jarvisVoiceOutputEnabled\) stopJarvisSpeech\(\);/);
});

test('the server-voice option is present in populateJarvisVoiceSelect, and treated as always valid (never overridden by auto-pick)', () => {
  const fnBody = js.slice(js.indexOf('function populateJarvisVoiceSelect'), js.indexOf('function populateJarvisVoiceSelect') + 1200);
  assert.match(fnBody, /value="__server__"/);
  assert.match(fnBody, /jarvisSelectedVoiceUri === '__server__' \|\|/);
});

test('speakJarvisReply POSTs to /api/assistant/speak and plays the response when the server voice is selected, otherwise uses speechSynthesis', () => {
  const fnBody = js.slice(js.indexOf('async function speakJarvisReply'), js.indexOf('async function speakJarvisReply') + 1800);
  assert.match(fnBody, /fetch\('\/api\/assistant\/speak'/);
  assert.match(fnBody, /jarvisCurrentAudioUrl = URL\.createObjectURL\(blob\);/);
  assert.match(fnBody, /new Audio\(jarvisCurrentAudioUrl\)/);
  assert.match(fnBody, /window\.speechSynthesis\.speak\(utterance\)/);
});

test('stopJarvisSpeech revokes the current server-voice object URL, avoiding a leak on interrupted playback', () => {
  const fnBody = js.slice(js.indexOf('function stopJarvisSpeech'), js.indexOf('function stopJarvisSpeech') + 400);
  assert.match(fnBody, /URL\.revokeObjectURL\(jarvisCurrentAudioUrl\)/);
});

test('populateJarvisVoiceSelect defaults to the server voice (not left in visual/state mismatch) when there is no stored preference and zero browser voices are available', () => {
  const fnBody = js.slice(js.indexOf('function populateJarvisVoiceSelect'), js.indexOf('function populateJarvisVoiceSelect') + 1200);
  const emptyBranch = fnBody.slice(fnBody.indexOf('if (jarvisVoices.length === 0)'), fnBody.indexOf('const storedStillValid'));
  // Only a genuinely absent preference defaults to the server voice — a real stored
  // browser voiceURI must NOT be clobbered while voices are still loading.
  assert.match(emptyBranch, /if \(!jarvisSelectedVoiceUri\) jarvisSelectedVoiceUri = '__server__';/);
});
