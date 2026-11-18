# Jarvis in the Dashboard

**Jarvis** in the sidebar is the AI assistant, now in the Dashboard. Ask about
your infrastructure in plain language. Jarvis reads live state through Incus
Control's read tools. Any change it suggests appears as a **Proposed action**
card: nothing runs until you approve it.

## How it works

- **The engine stays in Incus Control:** provider settings and the encrypted API key, the system prompt, read tools, the write-action policy and pending-action tickets.
- **The Dashboard is the interface.** It uses your own Control session for every call, so Control's rule that only the session that proposed an action can approve it is unchanged. The Dashboard adds no permissions of its own.
- **Replies stream** token by token. The Dashboard relays Control's stream as it arrives and cancels the upstream call when you leave the page, press **Stop**, or the stream is silent for two minutes.
- **Approving:** Control checks your role and the administrator policy again before running an action. Recreate proposals need an extra confirmation that the existing instance is permanently deleted. An expired or already-resolved proposal is reported, not retried.
- **Rendering:** replies are escaped before Markdown formatting (bold, code, lists, tables, code blocks), so model output can never inject markup into the page.
- **Conversation history:** stored in your browser per user (the last 100 messages). **New conversation** clears it.

## Settings

**Settings** on the Jarvis page lets an administrator:
- choose a provider (Anthropic, OpenAI, Gemini, OpenRouter or Ollama), a model and an optional base URL
- store an API key, which is write-only and never shown again
- run **Test connection**, or **Remove provider**
- set token prices for cost estimates and view or reset usage
- choose which actions Jarvis may propose. A turned-off action is never offered and is refused again at approval.

The list of actions comes from Control 0.2.0-alpha.57 or later. An older Control
shows only the actions already turned off.

## Not ported

Voice control is not ported (decision 2026-11-17). Jarvis is still available in
Control's own UI until that UI is retired.

Code:
- Dashboard: `lib/assistant.js` (routes), `lib/client.js` (`stream`), `public/workspace/assistant-ui.js` (page).
- Control: `routes/assistantConfig.js` (`availableActions`).

Tests: `test/assistant.test.js`, `browser-tests/assistant.spec.mjs`.
