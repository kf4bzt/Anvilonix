# Incus Control — Jarvis Server-Side Voice (Piper) — Design

## Context

Jarvis's browser-native voice output (shipped `:v75`-`:v77`) depends entirely on whatever `speechSynthesis` voices happen to be installed on the user's OS — great on macOS (Apple's built-in "Daniel" voice already matches the auto-pick heuristic), decent on Windows (Microsoft SAPI voices), often absent or poor-quality on Linux (depends on system TTS packages like `speech-dispatcher`/`espeak-ng` actually being installed, which many Linux desktops don't have by default).

The user wants a consistent "Jarvis" voice available regardless of which platform someone is on. This spec adds a self-hosted, server-synthesized voice option using **Piper** (an open-source neural TTS engine), as an ADDITIONAL choice alongside the existing browser-native voices — not a replacement, since the free Mac experience already works well and shouldn't be taken away.

## Verified facts (checked against real sources during brainstorming, not assumed)

- The actively-maintained Piper project is `OHF-Voice/piper1-gpl` (the original `rhasspy/piper` repo is archived; development moved). **License: GPL-3.0** (changed from the old repo's MIT license) — acceptable for a private, internally-hosted homelab tool that isn't itself being redistributed, but a real fact worth having on record.
- Distribution: `pip install piper-tts` — a **Python package**, not a self-contained binary. This means bundling it into `incus-control`'s currently pure-Node.js container image means adding a Python runtime and pip dependencies, a real (if modest) increase in image complexity/size — this was surfaced explicitly to the user before confirming the "bundle it" decision below, since it changes the cost of that choice from what was initially assumed.
- CLI usage (from the project's own `docs/CLI.md`): `python3 -m piper -m <model_name> -f <output.wav> -- '<text>'` writes a WAV file; `--output-raw` exists for streaming raw audio instead of writing a file (exact raw-stream framing — headered WAV vs. bare PCM needing manual header construction — is a build-time verification item, not assumed here). Voice models are fetched via `python3 -m piper.download_voices <model_name>`, which pulls from Piper's public Hugging Face-hosted catalog — no need to hand-construct a download URL.
- Confirmed real English-UK male voices in the catalog: **`alan`** and **`northern_english_male`** (folder names verified directly against the voice catalog). The exact bundled model — proposed as `en_GB-alan-medium` — and its available quality tier are a build-time verification item (confirm the model actually exists at that exact name/tier when running `download_voices`), matching this project's established practice of never asserting an unverified external identifier with false confidence.

## Scope decisions (from brainstorming)

- **Bundled into the existing `incus-control` image**, not a separate service/deployment — one deployment, no new networking to wire up, matching how every Jarvis feature so far has lived entirely in this one pod. Confirmed explicitly by the user AFTER the Python-dependency cost was made clear (not decided on the earlier, incomplete "just a binary" framing).
- **An additional voice option, not a replacement** for browser-native `speechSynthesis` — the existing voice dropdown gains one more entry representing the server voice, selected and used exactly like any browser voice.
- **No new external exposure**: the synthesis route sits behind this app's existing session auth, same as the rest of Jarvis — nothing about this feature is reachable without already being logged in.

## Architecture

**Image changes**: `incus-control`'s `Containerfile` adds a Python3 + pip layer, installs `piper-tts`, and runs `python3 -m piper.download_voices en_GB-alan-medium` (or the confirmed-correct name/tier) at build time so the voice model is baked into the image — no runtime download, no external network dependency once deployed.

**Backend**: a new `lib/piperTts.js` wraps a subprocess call to `python3 -m piper -m <model> --output-raw -- '<text>'` (or writes to a temp file and streams it back, depending on which the build-time verification finds actually works cleanly for programmatic use — this is an implementation-time decision, not fixed here) and returns WAV audio bytes. A new route, `POST /api/assistant/speak` (any authenticated role, matching the existing `POST /api/assistant/chat`/`explain` gating), takes `{text: string}` — the ALREADY-`stripMarkdownForSpeech`-cleaned text from the client (reusing that existing client-side conversion rather than duplicating markdown-stripping logic server-side) — runs it through the Piper wrapper, and responds with `Content-Type: audio/wav` and the raw audio bytes.

**Frontend**: the existing `#jarvis-voice-select` dropdown gains one pinned-first `<option>` representing the server voice (a synthetic value distinct from any real browser `voiceURI`, e.g. `__server__`). `speakJarvisReply` branches on which is selected: the existing `speechSynthesis.speak(...)` path for a browser voice, or a new path that `fetch()`es `/api/assistant/speak`, gets back an audio blob, and plays it via `new Audio(URL.createObjectURL(blob)).play()`. Whichever path is active, "stop what's currently speaking" (on toggle-off, on a new reply arriving) is handled uniformly — cancelling `speechSynthesis` OR pausing/resetting the currently-playing `Audio` element, whichever applies.

**Persistence**: the existing `localStorage`-based voice preference (`incus-control.jarvis.voiceUri`) is extended to also be able to store the synthetic server-voice value — no new storage key, just a new possible value for the existing one.

## Error handling

- Piper subprocess failure (unexpected error, corrupt model, unexpected exit code) → the route returns a clear error response; the UI shows the same inline note pattern already used for other Jarvis voice errors (not a blocking alert, not a crash of anything else).
- The feature has no "unconfigured" state to gate on (unlike the LLM provider, which needs admin-supplied credentials) — once this ships, the model is baked into the image and always available; the only failure mode is a genuine runtime error during synthesis, handled per the above.

## Testing

- Server-side: unit tests for `lib/piperTts.js` with an injectable subprocess-invocation function (matching this codebase's established injectable-function-with-real-default pattern, so no test ever actually shells out to Python), covering success and failure paths. Route tests for `POST /api/assistant/speak` (any-authenticated gating, request validation, error propagation) with the injected fake.
- Frontend: string-assertion UI tests (matching this codebase's established style) confirming the server-voice option exists in the dropdown, `speakJarvisReply`'s branch logic exists for both voice types, and the uniform stop-speaking behavior covers both paths.
- Build/image-level verification (not a `node --test` concern): confirming the bundled model actually loads and produces audio is inherently something to verify against the REAL built image, not mockable — this is called out explicitly as a live-check item for the deploy step, not something automated tests can cover.
