# Incus Control — Jarvis Chat — Design

## Context

This is the second of two sub-projects toward the broader "Jarvis" assistant vision (the first, [Jarvis AI in-app config](2026-08-04-incus-control-jarvis-ai-config-design.md), let an admin configure the LLM provider/credentials without redeploying — already shipped). This sub-project reworks the existing one-shot "Explain this log" feature into a persistent chat interface, deliberately reversing `PRODUCT_VISION.md` principle 5, "No chatbot bolted on — intelligence belongs inside logs, errors, creation flows, and maintenance workflows." That principle is explicitly revised by this spec, not accidentally violated — the user asked for it directly, and the app's own mission statement already names "Jarvis-like intelligence" as a goal.

This does NOT revise the AI safety model's staging (`PRODUCT_VISION.md`): the chat stays at **stage 1 — read-only explanations and summaries.** It can describe what it sees and answer questions about it; it must never claim to have taken, or offer to take, an action. Stage 2+ (suggested commands, action previews, policy-controlled automation) is Milestone 6 ("Approved AI Actions"), out of scope here.

## Scope decisions (from brainstorming)

- **Broader than log explanation**: the assistant can answer questions using live infrastructure data (fleet health, instance status, confidence scores, active alerts), not just explain pasted text.
- **Data access via a server-assembled snapshot, not tool-calling.** Before each turn, the server gathers a compact summary of current state and folds it into the system prompt. The LLM never decides what to fetch — the server controls exactly what's visible, and the same approach works identically across all four providers with no per-provider function-calling integration.
- **Snapshot covers the whole fleet** (every registered server), reusing the same `summarizeServer` logic that already powers `GET /api/overview` (Fleet Overview) — not scoped to a single currently-selected server, since the chat panel is available from anywhere in the app, including when nothing is selected.
- **Persistent slide-out panel, launcher icon in the topbar** (alongside the existing alerts bell) — available from any page, not tucked inside a specific center or dialog.
- **Ephemeral conversations**: held in the browser only, cleared on reload/navigation away; no server-side conversation storage or history browsing.
- **Any authenticated role** — matches the existing log-explanation feature's gating; the snapshot only includes data a viewer can already see elsewhere in the UI, so this grants no new access.

## Architecture

**Provider module generalization.** The three provider modules (`lib/assistantProviders/{anthropic,openai,gemini}.js`) currently take a single `text` string: `send({apiKey, baseUrl, model, system, text, fetchFn})`. This becomes `send({apiKey, baseUrl, model, system, messages, fetchFn})`, where `messages` is `[{role: 'user'|'assistant', content: string}]` — a direct generalization, not a rewrite, since each provider's own API already wants an array in roughly this shape (Anthropic and OpenAI already call theirs `messages`; Gemini's `contents` array just needs `role: 'model'` in place of `'assistant'`). This is a breaking change to each module's signature, so all three call sites update together in the same task.

**`lib/assistant.js`'s `createAssistant(...)` factory** gains a second method alongside the existing `explainText`:
- `explainText({text, kind})` — UNCHANGED behavior, now implemented as a thin wrapper: resolves the `kind`-based system prompt exactly as today, then calls the provider's `send(...)` with `messages: [{role:'user', content:text}]`. The Logs dialog's existing feature is not otherwise touched by this spec.
- `chat({messages, kind})` (new) — takes the FULL conversation array (already assembled by the caller — the route layer, not this factory, owns building the system prompt with the live snapshot folded in) and passes it straight through to the provider's `send(...)`.

**New route, `POST /api/assistant/chat`** (any authenticated role, matching `POST /api/assistant/explain`'s existing gating): body `{messages: [{role, content}, ...]}` — the client-held conversation so far, including the newest user message. The route:
1. `501` if `!resolveAssistant().enabled` (same convention as today).
2. Assembles the live snapshot (see below) and builds a system prompt: a short "you are Jarvis, the assistant built into Incus Control" persona line, an explicit restatement of the stage-1 boundary ("you can explain and summarize; you must never claim to perform, or offer to perform, an action — only a human administrator can act"), and the snapshot data itself.
3. Applies the length guard (see Error handling) to `messages`.
4. Calls `assistant.chat({messages: boundedMessages, kind: 'chat'})`, returns `{reply, trimmed: boolean}`.

**Snapshot assembly** — a new pure-ish function, `lib/assistantSnapshot.js`'s `buildSnapshot({serverStore, clientFactory, alertStore, updatesStore})`, reusing the SAME `summarizeServer(client, serverName)` from `lib/overview.js` that `GET /api/overview` already calls (per-server try/catch isolation identical to that route — one unreachable server doesn't break the whole snapshot), plus a compact read of currently-active alerts (`alertStore`) and any outstanding update-awareness flags (`updatesStore`). Returns a small, LLM-friendly plain-text or structured summary — NOT the raw API responses. This function is exercised directly by tests with fake stores/clients, never a real network call.

## UI

A new "Jarvis" launcher icon in the topbar, styled like the existing alerts bell (`#alerts-bell`), visible only when `GET /api/assistant/status` reports `enabled: true` (same graceful-absence pattern the Logs-dialog button already uses). Clicking it opens a slide-out panel (`#jarvis-chat-panel`) — a scrollable message list plus an input box and Send button. The panel keeps its own in-memory `messages` array (client-side only); each Send appends the user's message, calls `POST /api/assistant/chat` with the full array, appends the reply. Closing the panel or reloading the page discards it — no "are you sure" needed, since nothing is lost that the user can't just re-ask.

## Error handling

- Unconfigured provider → `501`, same as `POST /api/assistant/explain` today; the launcher icon simply doesn't render (mirrors the Logs dialog's Explain button).
- **Length guard**: unlike the single-shot log-explain endpoint (which truncates from the TAIL, keeping the most recent output), a growing conversation is trimmed from the **OLDEST** messages first when the combined character count exceeds a cap (reusing the same order-of-magnitude threshold as the existing `MAX_TEXT_LENGTH`, applied to the whole conversation rather than one log paste) — because in an ongoing conversation, the most recent turns are what's relevant, the opposite of a log tail. `trimmed: true` is returned whenever this happens and the UI shows a visible, non-blocking notice — never silent, per the same rule the log-explain feature already established.
- Provider errors (rate limit, invalid key, network failure) flow through the existing `e.expose`/`e.statusCode` convention; the chat panel shows an inline "Unable to get a response" message in the conversation, not a blocking alert — the failed turn stays visible so the user can retry or rephrase.
- A single unreachable registered server does not fail the whole snapshot (per-server isolation, matching `GET /api/overview`'s existing pattern) — it's simply omitted or marked unreachable in the summary.

## Testing

- `lib/assistantProviders/{anthropic,openai,gemini}.js`: existing tests updated for the new `messages`-array signature (mechanical reshape — single-message case is unchanged in intent), plus new tests covering an actual multi-turn `messages` array being sent in each provider's native shape.
- `lib/assistant.js`: existing `explainText` tests confirm unchanged behavior under the new wrapper; new tests for `chat({messages})` dispatching correctly.
- `lib/assistantSnapshot.js`: unit tests with fake `serverStore`/`clientFactory`/`alertStore`/`updatesStore`, including the per-server-unreachable-isolation case.
- `routes/assistant.js`'s new `POST /api/assistant/chat`: route tests with an injected fake `resolveAssistant`/snapshot builder — enabled/disabled, the length-guard-with-notice case, a provider-error case.
- UI string-assertion tests for the launcher icon and slide-out panel markup, matching this codebase's established UI-test style (no DOM harness exists in this project, per precedent).
