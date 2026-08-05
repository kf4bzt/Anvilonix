# Incus Control — Jarvis Voice Selection — Design

## Context

Jarvis's voice output (shipped `:v75`) reads replies aloud using whatever the browser's `speechSynthesis` picks by default — usually a generic voice with no particular character. The user wants it to sound more "Jarvis-like" (evoking the deep, deliberate, British-leaning AI voice the name references).

**Hard constraint, already established and not revisited here**: voice output stays browser-native only (`speechSynthesis`) — no paid TTS service, no backend involvement. This means there is no way to synthesize a genuinely custom voice; the feature can only choose among whatever voices are already installed on the user's OS/browser, and tune pitch/rate on top of whichever one is used.

## Scope decisions (from brainstorming)

- **Smart auto-pick, with manual override.** On first use (no stored preference yet), automatically search installed voices for name patterns commonly associated with a deep, British-leaning male voice (there is no reliable "gender" field in the Web Speech API — only cues embedded in each voice's human-readable name, which vary by OS/browser). A dropdown listing all installed voices lets the user override this guess at any time.
- **Pitch/rate tuning is a fixed, automatic adjustment**, not a user-exposed slider — whichever voice ends up in use gets a slightly lower pitch and slightly slower rate applied. Keeps the feature simple; a full audio-tuning panel is out of scope.
- **The chosen voice persists across reloads via `localStorage`** — a deliberate exception to the rest of Jarvis's ephemeral (reset-on-reload) session model, because voice choice is a personal/device preference, not conversation state. The read-aloud on/off toggle itself is unaffected and keeps resetting each session as already shipped.
- **Voice list loading is asynchronous in many browsers** — `speechSynthesis.getVoices()` can return an empty array on the very first call, with the real list arriving via a `voiceschanged` event. Both the auto-pick and the dropdown population must account for this, not assume voices are available immediately at page load.

## Architecture

**No backend involvement** — entirely `public/index.html`/`public/app.js`/`public/styles.css`, building on the existing voice-output code shipped in `:v75` (`speakJarvisReply`, `stripMarkdownForSpeech`, the `#jarvis-voice-toggle`).

**Voice list population**: a function that calls `speechSynthesis.getVoices()`, and — if it returns empty — also listens once for `speechSynthesis.onvoiceschanged` to retry. Once a non-empty list is available, it: (a) populates the new `#jarvis-voice-select` dropdown with one `<option>` per voice (label: the voice's `name`), and (b) determines which voice should be selected — a stored `localStorage` preference (matched by `voiceURI`, the stable identifier the API provides) if one exists and is still present in the current list, otherwise the result of the auto-pick heuristic below.

**Auto-pick heuristic** (runs only when no valid stored preference exists — never overrides an explicit manual choice): scans the voice list's `name` field (case-insensitive) against an ordered list of preferred substrings (e.g. `daniel`, `uk english male`, `george`, `ryan`, `arthur`) — first match wins. If nothing matches, falls back to any voice whose `lang` starts with `en-GB`, then any voice whose name contains `male` but not `female`, then finally the browser's own default voice (`voice.default === true`, or simply the first voice in the list if none is marked default).

**Applying the choice**: `speakJarvisReply` (already shipped) is extended to set `utterance.voice` to the currently-selected `SpeechSynthesisVoice` object (looked up by `voiceURI` at speak-time, not cached, since browsers can occasionally return new object instances for the "same" voice), plus fixed tuning constants (`utterance.pitch` slightly below 1, `utterance.rate` slightly below 1) applied unconditionally whenever a voice is set.

**Persistence**: selecting a voice from the dropdown writes its `voiceURI` to `localStorage` immediately; this is the ONLY piece of Jarvis-related state in `localStorage` — everything else about the conversation remains exactly as ephemeral as already shipped.

## UI

- `#jarvis-voice-select`, a `<select>` element added to `.jarvis-panel-head`, next to the existing `#jarvis-voice-toggle` — visible whenever the toggle itself would be (same `assistantEnabled && window.speechSynthesis` gate), so the preference can be set even before turning read-aloud on.
- Populated asynchronously per the Architecture section — shows a single disabled "Loading voices…" placeholder option until the real list arrives, never an empty/broken-looking dropdown.
- Selecting a different voice from the dropdown takes effect on the NEXT reply spoken — it never retroactively changes anything already read aloud (that's not something the Speech API supports mid-utterance anyway).

## Error handling

- Browser reports zero voices installed at all (rare, but possible on a minimal Linux install): the dropdown shows a single "No voices available" disabled option, and `speakJarvisReply` simply doesn't set `utterance.voice` (falls back to the browser's absolute default) — read-aloud keeps working, just without a chosen voice.
- A stored `voiceURI` preference from a previous session no longer matches any currently-installed voice (e.g. switched browsers/machines, or the same `localStorage` state loaded somewhere the previously-picked voice isn't installed): treated exactly like "no valid stored preference" — the auto-pick heuristic runs again and its result becomes the new stored preference.

## Testing

String-assertion UI tests (matching this codebase's established style — no DOM/audio harness available) confirming: the dropdown markup and its gating exist; the auto-pick heuristic's preferred-name list and fallback order are present in the correct priority sequence; the async `voiceschanged` handling exists (not just a single synchronous `getVoices()` call); `localStorage` is used for persistence (read on load, written on selection) and is the only new use of `localStorage` this feature introduces; `speakJarvisReply` sets `utterance.voice`/`pitch`/`rate`. Given the auto-pick heuristic (substring matching against a list, first-match-wins, ordered fallbacks) has zero DOM/browser-API dependency once given a plain array of `{name, lang, default}` objects, it should get the same kind of real functional test (source-extraction + isolated evaluation) already used for `stripMarkdownForSpeech` in the prior voice-control plan, rather than only a structural check.
