# Incus Control — Jarvis AI Config (In-App Provider Credentials) — Design

## Context

Milestone 5's assistant feature (log/error explanation, shipped `:v64`) and its multi-provider generalization (Anthropic/OpenAI/Gemini/Ollama, shipped `:v65`) are both currently configured exclusively via environment variables (`ASSISTANT_PROVIDER`, `ANTHROPIC_API_KEY`/`OPENAI_API_KEY`/`GEMINI_API_KEY`/`OLLAMA_BASE_URL`, `ASSISTANT_MODEL`), read once at server boot. Changing or enabling the provider requires editing the k8s deployment manifest and redeploying — no in-app path exists.

This is the first of two sub-projects toward a broader "Jarvis" assistant vision (the second, larger sub-project reworks the log-explanation feature into a persistent chatbot UI, replacing this project's earlier "no chatbot bolted on" stance — designed separately, after this one). This sub-project gives an admin an in-app way to configure and change the active provider/credentials without redeploying, which the chatbot work will build on.

## Scope decisions (from brainstorming)

- **Placement**: a new "Jarvis AI" tab inside the existing Operations Center (alongside Overview/Health/Resources/Activity/Actions), not a new top-level nav item or an Administration-group page.
- **In-app config fully replaces env var configuration.** `ASSISTANT_PROVIDER`/`ANTHROPIC_API_KEY`/`OPENAI_API_KEY`/`GEMINI_API_KEY`/`OLLAMA_BASE_URL`/`ASSISTANT_MODEL` are no longer read by the app at all going forward — the stored config in `data/assistant-config.json` is the only source of truth. (No live deployment currently has any of these set, since the feature has shipped inactive-by-default both times — there is no in-flight migration to design for.)
- **Includes a "Test connection" action** — a real, minimal API call to the provider using the form's current (possibly unsaved) values, surfacing success/failure before the admin commits a credential.
- **Applies immediately, no restart required.** The assistant is re-resolved from the stored config on every request that needs it (`GET /api/assistant/status`, `POST /api/assistant/explain`), the same pattern Alert config and Backup targets already use — not constructed once at boot.
- **Tab visibility**: any authenticated role sees read-only status (enabled/disabled, active provider) — consistent with the rest of the Operations Center being visible to all roles. Only admins see the credential/provider edit form, matching every other credential-handling surface in this app (Backup targets, Alert webhook secret, Resource management, Users).

## Architecture

**New store, `lib/assistantConfigStore.js`** — a single-record atomic JSON store (same `read`/`mutate` pattern as `lib/backupStore.js`/`lib/alertStore.js`), persisted at `data/assistant-config.json`. Shape:

```
{ schemaVersion: 1, provider: '' | 'anthropic' | 'openai' | 'gemini' | 'ollama', credentialEnc: null | {v,iv,tag,ct}, baseUrl: '', model: '' }
```

`credentialEnc` holds the encrypted API key (via `lib/secretBox.js`'s `encryptSecret`/`decryptSecret`, already used by Backup targets and the Alert webhook secret — no new crypto code). Ollama doesn't need a credential (only `baseUrl`), so `credentialEnc` stays `null` for that provider. Store methods: `getConfig()` (returns the raw record, including `credentialEnc` — an internal-only read), `setConfig(patch)` (merges, so omitting `apiKey` in a `PUT` preserves the existing encrypted value — identical semantics to `backupStore.updateTarget`), `clearConfig()` (resets to the empty/inactive shape).

**New routes, `routes/assistantConfig.js`** (admin-only, `requireRole('admin')` — this is a SEPARATE router from the existing `routes/assistant.js`, which stays any-authenticated for status/explain):

- `GET /api/assistant/config` → `{ provider, baseUrl, model, hasCredential: boolean }`. Never returns `credentialEnc` or any decrypted secret — same write-only-secret convention as `GET /api/backup-targets` omitting `secretEnc`.
- `PUT /api/assistant/config` → body `{ provider, apiKey?, baseUrl?, model? }`. Validates `provider` is one of the four recognized values (400 otherwise). If `apiKey` is provided and the provider needs one (anthropic/openai/gemini), encrypts and stores it; if omitted, the existing stored credential (if any) is preserved. `501` if `BACKUP_SECRET` isn't set and a credential is being written (mirrors `backupTargetRoutes`'s `needSecret` guard) — reading/saving `provider`/`baseUrl`/`model` alone (e.g. configuring `ollama`, which needs no secret) does NOT require `BACKUP_SECRET`.
- `DELETE /api/assistant/config` → clears the stored config back to inactive.
- `POST /api/assistant/config/test` → body `{ provider, apiKey?, baseUrl?, model? }` (same shape as `PUT`, and same "omit apiKey to use the currently-stored one" semantics — lets the admin test with an unsaved provider switch without needing to already have a key for it typed in, as long as one is already stored... actually: if `apiKey` omitted AND no credential is currently stored for a provider that needs one, respond `400` "apiKey required to test this provider"). Constructs a throwaway `createAssistant(...)` from the effective values and calls `explainText({text: 'This is a connectivity test from Incus Control.', kind: undefined})`, catching any error and returning `{ok: true}` or `{ok: false, error: <message>}` (using the existing `e.expose`-safe message when available, else a generic "connection test failed"). Does NOT save anything — purely a dry run.

**`lib/assistant.js` is UNCHANGED** — `createAssistant({provider, apiKey, baseUrl, model})` stays exactly as shipped in `:v65`; this sub-project only changes what feeds it and when.

**`server.js` changes**: the boot-time `assistant = createAssistant({...process.env...})` default parameter is replaced by an injectable `resolveAssistant` async function, defaulting to a real implementation that: reads `assistantConfigStore.getConfig()`, decrypts `credentialEnc` via `decryptSecret(credentialEnc, backupSecret)` when present, and calls `createAssistant({provider, apiKey, baseUrl, model})`, returning its `{enabled, explainText}` result. This happens on EVERY call (not cached) — `createAssistant` itself is a cheap pure function (no network I/O), so the only added cost is one JSON file read per status/explain request, consistent with how `getBackupStore()`/`getAlertStore()` are already re-read per-request elsewhere in this codebase.

**`routes/assistant.js` changes**: `assistantRoutes({ getAssistant })` (sync accessor) becomes `assistantRoutes({ resolveAssistant })` (async factory function). Both routes `await resolveAssistant()` instead of calling `getAssistant()` synchronously. Route control flow (check `.enabled` → 501, else call `.explainText(...)`) is otherwise unchanged.

**`test/_agent.js`**: the caller-facing `assistant` option (an object) is replaced with a `resolveAssistant` option (a function, or `undefined` to use the real default), passed through to `createApp`.

## UI

New "Jarvis AI" tab in the Operations Center's existing tab strip (`.center-tabs`), alongside Overview/Health/Resources/Activity/Actions. Content, rendered by a new `renderJarvisTab()`-style function called the same way `renderOperationsCenter`/`loadAuditCenter`/`loadUpdatesCenter` are dispatched by `openCenter`/the tab-switch handler:

- **Status card** (all roles): "Jarvis AI: Enabled — Anthropic" or "Jarvis AI: Not configured", sourced from `GET /api/assistant/status` (unchanged route/shape — still just `{enabled}`; the tab additionally calls the new admin `GET /api/assistant/config` to show the provider name, but only when the role is admin, since that route is admin-gated).
- **Config form** (admin only, hidden entirely for operator/viewer — checked via the same `role` state already used for `.admin-only` gating elsewhere in `app.js`): provider `<select>` (Anthropic/OpenAI/Gemini/Ollama, plus a blank/"Not configured" option that maps to clearing), conditional fields (API key password-style input for anthropic/openai/gemini; Base URL text input for ollama), optional Model override text input (placeholder text noting it's optional and provider-specific), Save button (`PUT`), Test button (`POST .../test`, shows inline result), Clear button (`DELETE`, confirms first). The API key field is never pre-filled with the real value (matches `hasCredential`-boolean convention) — it shows a placeholder like "(unchanged — leave blank to keep)" when `hasCredential` is true, an empty required field when false.

## Error handling

- `BACKUP_SECRET` unset + admin tries to save a credential-bearing provider → `501`, form shows "Remote/AI credentials require BACKUP_SECRET to be configured on the deployment" (reusing the exact phrasing pattern from Backup targets' equivalent message).
- Invalid `provider` value → `400`.
- Test-connection failures surface the provider's real error message inline (via the existing `e.expose` convention — no new error-shape work needed, `createAssistant`'s dispatched `send()` calls already throw this shape).
- A configured-but-currently-failing provider (e.g. revoked key) does NOT change `enabled` — `enabled` reflects "is a provider configured with a credential present", not "did the last call succeed." This matches the existing, already-shipped `enabled` semantics in `lib/assistant.js` — unchanged by this sub-project.

## Testing

- `lib/assistantConfigStore.js`: unit tests for `getConfig`/`setConfig` merge semantics/`clearConfig`, mirroring `backupStore`'s existing target tests.
- `routes/assistantConfig.js`: route tests for GET (never leaks the secret)/PUT (encrypts, preserves-on-omit, 400 on bad provider, 501 without `BACKUP_SECRET`)/DELETE/test-connection (fake `createAssistant`-equivalent injected, success and failure paths), plus a role-gate test (non-admin → 403).
- `server.js`'s `resolveAssistant` default: a test confirming it reads the store, decrypts, and constructs the same shape `createAssistant` already returns (can reuse `lib/assistant.js`'s own already-tested factory — this test is about the wiring, not re-testing `createAssistant` itself).
- `routes/assistant.js`: existing tests updated to inject a `resolveAssistant` async fake instead of the `assistant` object fake (mechanical reshape, same scenario coverage, per the precedent already set when `:v65` reshaped this same file from `getAssistantApiKey` to `getAssistant`).
- UI string-assertion tests for the new Jarvis AI tab (tab button present, admin-only form markup gated correctly), matching this codebase's established UI-test style.
