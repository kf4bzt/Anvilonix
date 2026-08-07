# Jarvis "Suggest a Fix" — Design Spec

## Problem

`PRODUCT_VISION.md`'s M5 roadmap's last remaining item is "suggested remediation plans." Jarvis chat already has everything needed to act on a suggestion (approval-gated write tools for snapshots, instance power actions, profile/network/storage/instance creation) and can already propose a matching write directive when a user's free-form question calls for one. What's missing is a *proactive trigger*: nothing today starts that conversation for the user from the place where a problem is already visible — an alert, a low confidence factor, a flagged update row. This phase closes that gap.

## Scope decisions (from brainstorming)

- **Reuse the existing Jarvis chat/directive/approval machinery entirely — zero new backend.** A "Suggest a fix" button opens the Jarvis panel and sends a pre-seeded question through the exact same `POST /api/assistant/chat` flow a manually-typed question already goes through. If Jarvis's response includes a write directive, the existing approval-card UI (already built, already reviewed) handles it identically to any other chat-proposed action. Nothing about the safety model changes.
- **Three surfaces, mirroring the Explain phase's scoping exactly**: Alerts (every non-resolved alert), Confidence (workload score below "Excellent"), Updates (flagged rows across the three sub-tables). Same `assistantEnabled` gate, same "only where there's something to act on" rule.
- **Audit is explicitly excluded.** A failed/denied audit entry isn't something Jarvis can propose an infrastructure fix for — it's access control working as intended, or a human process question, not a remediation target.
- **Reuses the existing Explain-phase formatters** (`formatAlertForExplain`, `formatConfidenceForExplain`, `formatUpdateRowForExplain`) as the factual basis of the seeded question, with a "suggest a fix" framing prefix instead of Explain's "explain this" framing — no new formatting logic.
- **A genuinely separate button from Explain, not a mode toggle on it.** Explain must remain guaranteed side-effect-free (it only ever calls the read-only `/api/assistant/explain` endpoint). "Suggest a fix" deliberately goes through `/api/assistant/chat`, which CAN produce an approval-gated proposal. Keeping them as two distinct, clearly-labeled buttons preserves that boundary instead of blurring it.
- **Appends to the existing Jarvis conversation, doesn't reset it.** Matches how a user asking a follow-up question naturally behaves — no new "start fresh vs. continue" decision surfaced to the user.
- **No new permission gating.** Same as typing a question into Jarvis manually: any authenticated role can trigger it (only the resulting write-directive approval, if any, remains operator-gated — unchanged, existing behavior).

## Architecture

**Refactor (pure, zero behavior change):** the existing `$('#jarvis-form')` submit handler's body (push user message, POST to `/api/assistant/chat`, handle `pendingAction`/`trimmed`/errors, re-render) is extracted into a new `async function sendJarvisMessage(text)`. The form handler becomes a thin wrapper: read the input, clear it, call `sendJarvisMessage(text)`. This mirrors the exact discipline used for the Logs-dialog refactor in the first M5 phase — extract shared logic without touching the already-tested surface's own behavior.

**New function**: `function askJarvisAbout(promptText)` — opens `#jarvis-panel` (same `classList.add('open')` the existing `#jarvis-launcher` click handler already does), focuses `#jarvis-input`, then calls `sendJarvisMessage(promptText)`.

**Three new buttons**, each following the established `data-*` delegation pattern from the Explain phase, gated identically (`assistantEnabled` + the same per-surface actionable condition):
- Alerts: alongside the existing Ack/Explain buttons on every non-resolved row. Seeded text: `Suggest a fix for this alert:\n${formatAlertForExplain(alert)}`.
- Confidence: alongside the existing Explain button in the drawer's confidence card, shown under the same sub-Excellent condition. Seeded text: `Suggest how to improve this workload's confidence score:\n${formatConfidenceForExplain(name, data)}`.
- Updates: alongside the existing Explain buttons on flagged daemon/image/guest-update rows. Seeded text: `Suggest how to address this:\n${formatUpdateRowForExplain(type, row)}`.

## Error handling

Identical to the existing Jarvis chat form — `sendJarvisMessage` already has its own try/catch pushing a system-role error message into the conversation on failure. No new error paths.

## Testing

- `test/static.test.js` gains assertions for the three new button ids.
- No new backend tests needed — no backend code changes in this phase.
- The `sendJarvisMessage` extraction is verified the same way the Logs refactor was: confirm every existing Jarvis-chat-related test (`test/assistant-*ui*.test.js` and any chat-flow tests) still passes unmodified, proving the refactor didn't change behavior.
- Live verification (via `kubectl port-forward`, no browser automation available): click "Suggest a fix" on a real alert/confidence-gap/update row against the real cluster and confirm the Jarvis panel opens with the question already sent and a real response appears — including, if the scenario naturally produces one (e.g. a workload missing a recovery point), a real approval card via the existing, unmodified approval flow.
