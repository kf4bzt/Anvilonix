# New Instance Configuration Guidance — Design Spec

## Problem

`PRODUCT_VISION.md`'s M5 roadmap names four remaining phases: natural-language inventory queries, configuration guidance, suggested remediation plans, and (already shipped) generalizing "Explain" beyond Logs. This phase builds configuration guidance, scoped to the highest-value moment for it: the New Instance creation dialog (`#create-dialog`), where a user has filled in a proposed spec (image, cpu/memory/disk, profiles, network, ports, target member) but hasn't yet clicked Create. Mistakes made here (undersized resources, no profile granting a disk/GPU device the workload needs, an instance quietly exposed to the wrong network) are more consequential and harder to notice in the moment than in an Explain-after-the-fact flow.

## Scope decisions (from brainstorming)

- **Surface: the New Instance dialog only.** The existing instance Config editor and the Profile/Network/Storage Pool editors are explicitly out of scope for this phase — each is a separate future sub-phase if wanted.
- **Trigger: an on-demand "Get AI suggestions" button**, not automatic-as-you-type. Matches how every Explain trigger in this app already works (no surprise API calls, no cost/latency on every keystroke, no risk of nagging with stale advice mid-edit).
- **Purely advisory text, same posture as Explain.** No "apply this suggestion" button, no directive/ticket mechanism, no change to what clicking Create actually does. `PRODUCT_VISION.md`'s AI safety model lists "Suggested commands and configuration changes" as stage 2, but this phase implements it exactly like stage 1 (Explain) in mechanism — a plain-language response, nothing actionable returned. An "apply this" affordance is explicitly deferred to the separate "suggested remediation plans" M5 item, not this one.
- **No backend route changes.** Reuses the exact same `POST /api/assistant/explain {text, kind}` endpoint every other Explain surface uses. Only `lib/assistant.js`'s `SYSTEM_PROMPTS` map grows by one entry (`createInstance`).
- **Reuses the shared `#explain-dialog` / `openExplainDialog(text, kind, contextLabel)`** from the prior M5 phase — no new dialog markup.
- **Same permission model as every other Explain button**: gated on `assistantEnabled` only, open to any authenticated role (instance creation itself is already permission-gated elsewhere; this button is informational and doesn't submit anything).
- **No validation gating on the button.** It sends whatever fields are currently filled in, even if incomplete (e.g. no name yet) — the model can and should comment on obvious gaps as part of its advice, rather than the UI trying to pre-validate "enough" has been filled in.

## Architecture

**Backend** — `lib/assistant.js`'s `SYSTEM_PROMPTS` gains one entry, `createInstance`: instructs the model to review a proposed Incus instance-creation spec and suggest concrete, specific improvements (resource sizing, profiles that might be missing for the stated image/workload, network exposure, disk size) — explicitly told it is reviewing a *proposed* spec, not one that has been created, and must never claim to have made or be about to make any change. No other backend changes.

**Frontend** — a new `type="button" id="c-suggest"` in `#create-dialog`'s `<menu>` (alongside the existing Cancel / Save as template / Launch buttons), hidden unless `assistantEnabled` (toggled wherever the dialog is opened, matching the existing `#logs-explain`-style gate). Its click handler:
1. Calls the existing `collectCreateFields()` (already shared between the Create submit handler and Save-as-template — this phase becomes its third consumer, with zero changes to that function).
2. Passes the result through a new pure formatter, `formatCreateSpecForGuidance(spec, name)`, producing a readable multi-line summary (workload type, image, cpu/memory/disk, profiles, network, ports, target member, name if entered) — same style as `formatAlertForExplain`/`formatConfidenceForExplain`/etc. from the prior phase, not raw JSON.
3. Calls `openExplainDialog(text, 'createInstance', name || 'New instance')`.

## Error handling

Identical to every other Explain surface — funnels through the existing `explainRequest`/`openExplainDialog`, so a disabled/unconfigured provider or a network error renders the same "Unable to generate an explanation: ..." message in the shared dialog. Nothing new to handle.

## Testing

- `lib/assistant.js`: unit test confirming the new `createInstance` system prompt resolves distinctly (same style as the four-kind test from the prior phase).
- `formatCreateSpecForGuidance` is a small pure function with no DOM dependency — add a direct `node:test` unit test covering a representative spec (all fields present) and a sparse one (only image + type, everything else omitted), confirming omitted fields don't appear as "undefined" in the output text.
- `test/static.test.js` gains an assertion for the new `#c-suggest` button id.
- Live verification (via `kubectl port-forward`, no browser automation available): confirm the button is present only when `assistantEnabled`, and do at least one real round-trip through the shared dialog with a filled-in spec.
