# Incus Control — Jarvis Voice Control — Design

## Context

Jarvis Chat (topbar slide-out + full-page view, sharing one conversation) currently only supports typed input and read text output. The user wants voice control — speaking a question instead of typing, and having replies read back.

## Scope decisions (from brainstorming)

- **Both directions**: voice input (speak your question) AND voice output (replies read aloud), not just one.
- **Browser-native only**: the Web Speech API (`SpeechRecognition` for input, `speechSynthesis` for output) — entirely client-side, no new backend routes, no new dependencies, no per-use API cost. This matches the app's established lean-footprint philosophy. Trade-off, accepted: support is strong in Chrome/Edge and inconsistent-to-absent in Firefox/Safari; a browser that lacks either API simply doesn't show that control (feature-detected), with typing/reading text continuing to work exactly as today — no fallback voice pipeline is built for unsupported browsers.
- **Transcribed speech never auto-sends.** It lands in the existing text input for review/edit, same as typing, then the user hits Send (or presses Enter) as normal. This is a deliberate safety choice, not just a UX default: Jarvis can propose real infrastructure changes (create_instance), so a misheard word must never be able to reach the model without a chance to review it first.
- **Voice output is off by default, toggled on.** Once toggled on, every new reply is read aloud until toggled off again — not a per-message "read this one aloud" button, and not always-on with no way to silence it.
- **Because there is exactly one `#jarvis-panel` element** (shared by the slide-out panel and the full-page view, per the earlier full-page-view work — never duplicated), adding the mic/speaker controls to that one panel makes them available in both presentations automatically, with no extra wiring.

## Architecture

**No backend involvement.** This is entirely a `public/index.html`/`public/app.js`/`public/styles.css` change.

**Voice input:**
- A mic button (`#jarvis-mic`) added to the existing `#jarvis-input-row`, next to the text input.
- Feature-detected at boot: `window.SpeechRecognition || window.webkitSpeechRecognition`. If neither exists, the button is never shown (not shown-then-disabled — genuinely absent, matching how `#jarvis-launcher`/`#nav-jarvis` are already hidden-by-default-until-gated elsewhere in this file).
- Click starts a `SpeechRecognition` session (`continuous: false`, `interimResults: true` for live feedback while speaking). It stops automatically when the API detects the end of speech, or immediately if the mic button is clicked again while listening.
- **While listening, any in-progress `speechSynthesis` utterance is cancelled immediately** — prevents Jarvis's own voice from being picked up by the microphone and prevents overlapping/confusing audio.
- On a result, the final transcript is placed into `#jarvis-input`'s value (appending to, not overwriting, anything already typed there, separated by a space if the field wasn't empty) — never auto-submitted.
- Errors (`onerror`: permission denied, no speech detected, network issue for the recognition service) surface as a small, non-blocking inline note near the input (matching the existing pattern used for chat send failures — an inline note, not a blocking alert), and reset the mic button to its idle state.

**Voice output:**
- A speaker toggle (`#jarvis-voice-toggle`) added to the panel header (`.jarvis-panel-head`), next to the existing close button. Feature-detected on `window.speechSynthesis` the same way the mic button is — absent entirely if unsupported.
- A simple boolean, persisted only in memory for the session (not localStorage — resets to off on reload, consistent with the rest of this feature's "ephemeral, cleared on reload" conversation model).
- When ON, every time a new assistant message is appended to `jarvisMessages` (in the existing chat-submit success path), its content is converted to a speech-friendly plain-text version and passed to `speechSynthesis.speak(...)`.
- **Speech-friendly conversion**: reuses the same underlying escaped/raw text `renderJarvisMarkdown` already works from, but strips markdown syntax (`**`, `` ` ``, table pipes `|`, table separator rows, leading list markers `-`/`*`) down to plain prose rather than converting it to HTML — a new small pure function, not a variant of the HTML renderer (different output type, kept as a separate function for clarity).
- Turning the toggle off calls `speechSynthesis.cancel()` immediately, stopping whatever is currently being read.
- Action-card descriptions and system notices (trim/error messages) are NOT read aloud — only actual assistant chat replies, matching what a user would expect from "read Jarvis's answers to me."

## UI

- `#jarvis-mic` button in `#jarvis-input-row`, icon-only (🎤), toggles a `.listening` class for a visual "recording" indicator (e.g. a pulsing dot or color change) while active.
- `#jarvis-voice-toggle` button in `.jarvis-panel-head`, icon-only (🔊/🔇 depending on state), reflects current on/off state visually.
- Both use the same CSS custom properties (`--panel2`, `--edge`, `--primary`) already established for the panel's existing controls — no new visual language.

## Error handling

- Unsupported browser: controls simply don't render — no broken/disabled buttons, no error message, since typing/reading text is unaffected and remains the fully-functional fallback.
- Microphone permission denied: inline note near the input ("Microphone access was denied — you can still type your question."), mic button returns to idle state.
- No speech detected / recognition network error: inline note ("Didn't catch that — try again or type your question."), mic button returns to idle state.
- Speech synthesis failure (rare, e.g. no voices installed): fails silently — the reply is still shown as text as it always was, voice is a supplement, not a requirement to read a reply.

## Testing

String-assertion UI tests (matching this codebase's established style, since there's no DOM/audio test harness — Web Speech API interactions cannot be meaningfully unit-tested without a browser): confirm the mic/speaker button markup exists, the feature-detection guards exist (`window.SpeechRecognition || window.webkitSpeechRecognition` / `window.speechSynthesis`), the transcript-append behavior appends rather than overwrites existing input text, the plain-text-for-speech conversion function exists and is distinct from `renderJarvisMarkdown`, and that listening cancels any in-progress speech synthesis. Given the inherent limits of testing browser speech APIs without a real browser, this is the same "structural verification, not runtime behavior" testing approach already used for the rest of the Jarvis UI in this codebase — genuine functional verification happens via the user trying it in a real browser, the same handoff already established for prior Jarvis UI work in this project.
