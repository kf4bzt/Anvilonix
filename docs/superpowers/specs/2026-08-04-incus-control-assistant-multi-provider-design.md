# Incus Control — Assistant: Multi-Provider Support — Design

## Context

Milestone 5 Phase 1 (log & error explanation, shipped on `:v64`) deliberately chose "a single, direct Anthropic integration to start... not a pluggable multi-provider abstraction," with the explicit note that a provider abstraction "could be added later if ever needed." That need has arrived: the user is concerned about a single point of failure if Anthropic access is ever restricted for this use case, and wants the ability to switch providers without a code change.

This spec **revises** that earlier scope decision. It does not change anything about Phase 1's UI, routes, or safety framing (embedded-in-the-Logs-dialog, read-only, graceful-absence-when-unconfigured, pre-click privacy disclosure, tail-truncation-with-notice) — only what sits behind `lib/assistant.js`.

## Scope decisions (from brainstorming)

- **Three providers**: Anthropic (already built), OpenAI, Google Gemini, plus a local/self-hosted option via Ollama.
- **One active provider at a time**, selected by configuration — no automatic runtime failover between providers. If a provider becomes unavailable, an administrator reconfigures and redeploys; the app does not attempt to silently retry against a different provider mid-request.
- **Ollama is implemented by reusing the OpenAI adapter** against a configurable local `baseUrl`, not a bespoke fourth integration — Ollama's OpenAI-compatible endpoint makes this a legitimate simplification, not a shortcut that loses functionality.
- **The model identifier becomes configurable** (`ASSISTANT_MODEL`, optional, falls back to a per-provider default), directly addressing the exact failure mode hit and fixed in Phase 1 (a hardcoded model ID went stale). A future model rename/retirement is now an env var change, not a code change and redeploy.

## Architecture

**Provider modules**, one file per external API shape: `lib/assistantProviders/anthropic.js`, `lib/assistantProviders/openai.js`, `lib/assistantProviders/gemini.js` — each exporting the same low-level signature:

```
async function send({ apiKey, baseUrl, model, system, text, fetchFn }) -> Promise<string>
```

This mirrors this project's established pattern of splitting genuinely distinct concerns into separate small files (e.g. the Update Awareness epic's `lib/updateCheck.js`/`lib/imageFreshness.js`/`lib/guestUpdateProbe.js` split) rather than one file with a growing per-provider switch. `anthropic.js` already exists in spirit as the body of the current `lib/assistant.js`'s `explainText` — this phase extracts it into this shape and adds siblings.

**Ollama has no dedicated file.** It's configured as `provider: 'openai'` with `baseUrl` pointed at the local Ollama instance's OpenAI-compatible endpoint (`{OLLAMA_BASE_URL}/v1`) and no real API key (Ollama's compatible endpoint accepts/ignores an `Authorization` header). The provider-selection layer (below) maps the user-facing `ASSISTANT_PROVIDER=ollama` configuration onto `openai.js` with the right `baseUrl`, so from the adapter's perspective there is no "Ollama adapter" — just the OpenAI one pointed somewhere else.

**`lib/assistant.js` becomes a factory**, matching this codebase's established `createXStore(path)` / `createIncusClient({request})` pattern (a `createX(...)` function returning an object with methods), replacing the current one-shot `explainText({apiKey, text, kind})` export:

```
createAssistant({ provider, apiKey, baseUrl, model }) -> { enabled: boolean, explainText: async ({ text, kind }) => string }
```

- `enabled` is `true` iff `provider` is a recognized value AND that provider's required config is present (Anthropic/OpenAI/Gemini need `apiKey`; the Ollama-via-OpenAI path needs `baseUrl` but not a real `apiKey`).
- `explainText({ text, kind })` internally resolves the `kind`-based system prompt (unchanged logic from Phase 1, still lives in `lib/assistant.js` since it's shared across all providers, not provider-specific) and the per-provider default model (unless `ASSISTANT_MODEL` overrides it), then dispatches to the correct provider module's `send(...)`.
- If `enabled` is `false`, calling `explainText` throws the same `501`-worthy error shape the route layer already handles — OR, more consistent with the factory pattern, the route layer checks `assistant.enabled` directly before ever calling `explainText` (matching the design of Phase 1's route, which already checks a boolean before calling anything) — exact mechanics decided at implementation time, but the OBSERVABLE behavior (graceful `501` when unconfigured) must not change from what's already shipped and tested.

**`server.js`** constructs exactly ONE `assistant` instance at startup, resolving `provider`/`apiKey`/`baseUrl`/`model` from environment variables (see below), and passes it (not a raw `apiKey`) to `assistantRoutes(...)`.

**`routes/assistant.js` DOES need a small, mechanical change** — this corrects an inaccurate claim made earlier in this same design session. The route as actually shipped in Phase 1 is `assistantRoutes({ getAssistantApiKey, explainText })`: it takes a raw API-key accessor SEPARATELY from `explainText`, and calls `explainText({ apiKey: getAssistantApiKey(), text, kind })` — i.e. Phase 1's `explainText` still takes `apiKey` as a per-call argument, not something baked in ahead of time. Under this phase's factory design, `explainText({ text, kind })` no longer takes `apiKey` at all (it's resolved once, at `createAssistant(...)` construction time). So the route changes from `{ getAssistantApiKey, explainText }` to a single `{ getAssistant }` (or equivalent) accessor returning the `{ enabled, explainText }` object: the `501` check becomes `!assistant.enabled` instead of `!getAssistantApiKey()`, and the call becomes `assistant.explainText({ text, kind })` instead of `explainText({ apiKey, text, kind })`. This is a same-shape, mechanical swap — the route's control flow (501 → 400 → truncate → call → respond) is unchanged — but it IS a real code change to this file, not a no-op. The UI (`public/app.js`) genuinely needs no changes, since it only ever talks to the HTTP routes, never to `lib/assistant.js` directly.

## Configuration

All new env vars are optional; leaving `ASSISTANT_PROVIDER` unset keeps the feature fully inactive, identical to today's behavior with no `ANTHROPIC_API_KEY` set.

| Var | Values | Notes |
|---|---|---|
| `ASSISTANT_PROVIDER` | `anthropic` \| `openai` \| `gemini` \| `ollama` | unset = feature inactive |
| `ANTHROPIC_API_KEY` | — | used when provider is `anthropic` |
| `OPENAI_API_KEY` | — | used when provider is `openai` |
| `GEMINI_API_KEY` | — | used when provider is `gemini` |
| `OLLAMA_BASE_URL` | e.g. `http://ollama.default.svc.cluster.local:11434` | used when provider is `ollama`; no API key required |
| `ASSISTANT_MODEL` | any model string | optional; overrides the per-provider default |

## API shape notes (documented, stable APIs — but exact model ID strings are the risk category, per the Phase 1 lesson)

- **Anthropic**: `POST https://api.anthropic.com/v1/messages`, `x-api-key`/`anthropic-version` headers, `{model, max_tokens, system, messages:[{role:'user',content}]}` → `content[0].text`. (Already implemented and live.)
- **OpenAI** (and Ollama via this same code path): `POST {baseUrl}/chat/completions`, `Authorization: Bearer <apiKey>` header, `{model, max_tokens, messages:[{role:'system',content:system},{role:'user',content:text}]}` → `choices[0].message.content`.
- **Gemini**: `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={apiKey}`, `{system_instruction:{parts:[{text:system}]}, contents:[{role:'user',parts:[{text}]}]}` → `candidates[0].content.parts[0].text`.

Request/response SHAPES above are stable, long-documented API contracts, not the kind of thing that churns — but the exact per-provider DEFAULT MODEL ID strings this implementation ships with are the same category of risk that bit Phase 1's Anthropic integration (a real model got retired). Each provider module's default model constant must carry the same "confirm against the provider's current model list" honesty flag Phase 1 used, and `ASSISTANT_MODEL` exists specifically so this doesn't require a code change to fix later.

## Error handling

- An invalid/unrecognized `ASSISTANT_PROVIDER` value behaves the same as unset — `enabled: false` — rather than crashing the app at startup. A typo in this env var must degrade gracefully, not take down the pod.
- Provider-specific error responses (rate limits, invalid key, model-not-found) all flow through the SAME `e.statusCode`/`e.expose = true` convention already established in Phase 1's `lib/assistant.js` — the route layer and UI don't need to know which provider produced an error; they already handle this shape generically.
- Ollama being unreachable (network error to the local `baseUrl`, e.g. the Ollama pod is down) surfaces through the same generic error path — no special-casing "local network error" vs. "cloud API error."

## Testing

- Each provider module (`anthropic.js`, `openai.js`, `gemini.js`) gets its own pure-ish unit test file with an injected fake `fetchFn` (no real network calls), mirroring Phase 1's existing `test/assistant.test.js` style — request-shape and response-parsing assertions per provider.
- `lib/assistant.js`'s factory gets tests confirming: `enabled` is correctly computed for each provider/config combination (including the invalid-provider-value case), the Ollama-via-OpenAI-adapter routing (confirm it dispatches to the same code path as a real OpenAI config, just with a different `baseUrl` and no key), and the `ASSISTANT_MODEL` override behavior.
- `routes/assistant.js`'s existing tests (`test/assistant-api.test.js`) need updating to match the route's new constructor shape (`{ getAssistant }` returning `{ enabled, explainText }`, instead of the current `{ getAssistantApiKey, explainText }`) — the existing test SCENARIOS (enabled/disabled, 400 on empty text, tail-truncation-with-notice) carry over unchanged in intent, only the fake object's shape changes to match the new route signature.
