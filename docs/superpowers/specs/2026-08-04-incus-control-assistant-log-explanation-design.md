# Incus Control — Milestone 5 (Assistant Preview), Phase 1: Log & Error Explanation — Design

## Context

Milestone 5 ("Assistant Preview") is the next milestone after Milestone 4 (Operations), which shipped in full. Per this project's own `ROADMAP.md` and `PRODUCT_VISION.md`, Milestone 5 covers: a read-only assistant, log/error explanation, natural-language inventory queries, configuration guidance, suggested remediation plans, and context-aware "Explain" actions throughout the UI.

Two pre-existing, authoritative design constraints govern this milestone (found in `PRODUCT_VISION.md` and `MANIFESTO.md`, not invented for this spec):

- **"No chatbot bolted on — intelligence belongs inside logs, errors, creation flows, and maintenance workflows."** (`PRODUCT_VISION.md` principle 5) — this milestone is NOT a floating chat window; it's embedded "Explain" affordances at specific points in the existing UI.
- **AI safety model, stage 1: "Read-only explanations and summaries."** (`PRODUCT_VISION.md`) — Milestone 5 must never suggest or take actions; that's explicitly deferred to Milestone 6 ("Approved AI Actions").

This spec covers only the FIRST phase of Milestone 5: log & error explanation, starting with the Logs dialog. The other listed capabilities (natural-language inventory queries, configuration guidance, suggested remediation plans, and generalizing "Explain" to other UI surfaces) are explicitly deferred to later phases, planned separately once this phase is proven.

## Scope decisions (from brainstorming)

- **LLM backend: Anthropic (Claude), cloud API.** Not a local/self-hosted model, and not a pluggable multi-provider abstraction — a single, direct integration to start. (A local-model option or provider abstraction could be added later if ever needed, but building for that flexibility now would be premature.)
- **API key: `ANTHROPIC_API_KEY`, an optional environment variable**, read at startup — the exact same "gracefully absent" pattern this app already uses for `BACKUP_SECRET`. If unset, the feature is simply invisible (no "Explain" buttons render), not broken or erroring.
- **First UI target: the existing Logs dialog.** Not error banners app-wide (that generalization — "context-aware Explain actions throughout the UI" — is explicitly a later phase of this same milestone, once the core explain-primitive is proven here).
- **Role gating: any authenticated role**, matching this app's established philosophy that a viewer who can already see something (a log) isn't granted new access by also being able to ask for an explanation of it.

## Architecture

**New environment variable:** `ANTHROPIC_API_KEY`, read once at startup, threaded through `createApp` the same way `backupSecret` already is (a resolved value passed to the routes/lib that need it, defaulting from `process.env.ANTHROPIC_API_KEY`).

**New route:** `GET /api/assistant/status` — any authenticated role, no request body. Returns `{ enabled: boolean }` (true iff the API key is configured). The frontend fetches this once (e.g. at app boot, alongside other startup calls) and uses it to decide whether to render any "Explain" UI at all — no error states or broken buttons to design around when the feature is off.

**New lib module, `lib/assistant.js`:** a thin wrapper around Anthropic's Messages API using the platform's built-in `fetch()` — NOT a new SDK dependency, matching this codebase's established pattern of calling third-party HTTP APIs directly (e.g. `lib/simplestreams.js`'s remote-catalog fetch, `lib/incusClient.js`'s raw HTTPS transport) rather than adding new npm packages for what a single well-scoped HTTP call already covers. Core function: `explainText({ apiKey, text, kind }) -> Promise<string>`, injectable in tests the same way `fetchRemoteImages`/`fetchLatestIncusVersion` already are (a real implementation with a sensible default, overridable via `createApp`'s constructor options for tests, so no test ever makes a real network call to Anthropic).

`kind` (e.g. `'log'`) selects the system prompt framing ("You are helping a system administrator understand this log output from a Linux container/VM management platform...") — kept as a simple switch inside `explainText`, not a templating system, since this phase only has one `kind`.

**New route:** `POST /api/assistant/explain` — any authenticated role. Body: `{ text: string, kind: string }`. The `text` is whatever the UI already has loaded client-side (the currently-displayed log content) — the route does NOT re-fetch anything from Incus itself; it's a thin, Incus-agnostic "explain this text" primitive, reusable by later phases for other kinds of text (error messages, recommendations, etc.) without new route plumbing. Validates `text` is present and non-empty, and enforces a length cap (~12,000 characters — a basic cost/abuse guardrail, not a hard architectural constraint) by truncating or rejecting oversized input (exact behavior — truncate-with-a-note vs. reject — decided at implementation time). If the API key isn't configured, returns `501` (matching this app's existing convention for "capability not configured" responses, e.g. `getBackupSecret()`'s `501` checks in `routes/backups.js`/`routes/alerts.js`).

**UI:** an "Explain" button added to the existing Logs dialog (`#logs-dialog` in `public/index.html`), rendered/enabled only when `GET /api/assistant/status` reported `enabled: true`. Clicking it sends the currently-displayed log text to `POST /api/assistant/explain` and renders the returned explanation in an embedded panel within the SAME dialog (not a new window, not a persistent chat thread — closing the Logs dialog discards the explanation, matching the transient, contextual nature the "no chatbot bolted on" principle calls for). A small, persistent, non-blocking privacy note is shown near the button whenever the feature is available: *"Explanations are generated by Anthropic's API — log content is sent for processing."*

## Error handling

- `ANTHROPIC_API_KEY` not configured → `GET /api/assistant/status` returns `enabled: false`; the UI never shows the button; `POST /api/assistant/explain` (if somehow called anyway) returns `501`.
- Anthropic API call fails (network error, rate limit, invalid key) → `POST /api/assistant/explain` surfaces a clear error to the caller (matching this app's existing `e.expose = true` pattern for safe-to-show upstream error text); the UI shows an inline "Unable to generate an explanation" message in the same embedded panel, not a blocking dialog or alert.
- Oversized `text` → handled per the length-cap decision above; either way, never silently sends a truncated-without-notice explanation that looks complete but wasn't based on the full log.

## Testing

Consistent with the rest of the codebase:
- Pure-ish unit tests for `lib/assistant.js`'s `explainText`, with an injected fake `fetch` (no real network calls), covering the request-shape/response-parsing logic and the `kind`-based prompt selection.
- API tests for both new routes (`GET /api/assistant/status`, `POST /api/assistant/explain`) with a fake/injected `explainText`, covering the enabled/disabled states, the `501` when unconfigured, and basic input validation.
- String-assertion UI tests for the Logs dialog's new "Explain" button and privacy note, mirroring this codebase's established UI-test style.
