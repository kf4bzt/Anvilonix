# Generalize "Explain" Beyond Logs — Design Spec

## Problem

Milestone 5 Phase 1 (`:v64`) shipped a single-purpose "Explain" feature scoped to the Logs dialog: `POST /api/assistant/explain {text, kind}` sends text to whichever AI provider is configured (`lib/assistant.js`'s `createAssistant`) and returns a plain-language explanation. `PRODUCT_VISION.md`'s stated Milestone 5 roadmap always intended this to generalize ("generalizing 'Explain' to other UI surfaces beyond the Logs dialog"), and three other surfaces in the app already show data a user would benefit from having explained: firing alerts, a workload's confidence-score breakdown, failed audit entries, and flagged rows in the Updates center. This phase extends the existing pattern to those four surfaces without adding any new AI capability stage (still purely read-only explanation — stage 1 of the AI safety model in `PRODUCT_VISION.md`).

## Scope decisions (from brainstorming)

- **Four surfaces, chosen from the full remaining M5 roadmap**: Alerts (Health center), per-workload Confidence breakdown (instance drawer), Audit entries (Audit center), Updates center rows. Configuration guidance and suggested remediation plans remain unbuilt, deferred to a later phase.
- **Explain only where there's something to explain.** Rows/entries that are already fine get no button — an alert row is inherently actionable (only non-resolved alerts render at all), but a 100%-confidence workload, a successful audit entry, or a fully-current update row has nothing worth explaining. Concretely: Alerts — every non-resolved alert. Confidence — only when `confidenceClass(score) !== 'excellent'`. Audit — only `outcome === 'failure'` rows. Updates — only rows flagged `outdated`/`mismatched`/`pending > 0` across its three sub-tables (daemon version, image freshness, guest package updates).
- **One shared dialog, not four inline panels.** The Logs dialog's inline `#logs-explanation` panel pattern works there because there's exactly one Explain button per dialog. These four surfaces are lists with many potential trigger points (many alert rows, many audit rows, three update tables) — a single reusable `#explain-dialog` + `openExplainDialog(text, kind, contextLabel)` avoids building and maintaining four bespoke inline-panel implementations, at the minor cost of losing the "explanation appears right next to what it explains" placement Logs has.
- **No backend route changes.** `POST /api/assistant/explain` already accepts an arbitrary `kind` and falls back to `DEFAULT_SYSTEM_PROMPT` for anything not in `SYSTEM_PROMPTS` — so wiring in `alert`/`confidence`/`audit`/`update` is purely additive to `lib/assistant.js`'s `SYSTEM_PROMPTS` map. No new routes, no new request/response shape.
- **Same permission model as the existing Explain button**: open to any authenticated role. This is unchanged for Alerts/Confidence (already viewer-visible surfaces) and Updates (also viewer-visible). Audit is naturally admin-only because the Audit nav item itself is `admin-only` — no new gating logic is needed anywhere.
- **Privacy disclosure must be visible before the click that sends data**, not only inside the resulting dialog. This directly repeats a real Important finding from M5 Phase 1's own final review (the disclosure originally only appeared after the click). Each surface gets one static disclosure sentence placed near its Explain button(s), not per-row.

## Architecture

**Backend** — `lib/assistant.js`'s `SYSTEM_PROMPTS` gains four entries alongside the existing `log` one:

- `alert`: explain what a firing alert means and what to check.
- `confidence`: explain why a workload's confidence score is what it is, given its weakest factor(s).
- `audit`: explain what a failed/denied audit action likely means.
- `update`: explain why a flagged version/image/package-update row matters and what upgrading involves.

No other backend changes.

**Frontend — shared dialog.** New `#explain-dialog` (native `<dialog>`, mirroring `#logs-dialog`'s structure: title area, body, Close button) and `openExplainDialog(text, kind, contextLabel)`, generalizing `#logs-explain`'s existing click handler almost verbatim: show the dialog, set body to "Generating explanation…", `POST /api/assistant/explain {text, kind}`, render the result (or the existing truncation-note prefix, kept for consistency even though these shorter texts are unlikely to hit the size cap), or an error message on failure. `$('#logs-explain')`'s handler is refactored to call this shared function instead of duplicating the logic, so there is exactly one implementation of "call explain and render the result" in the codebase.

**Per-surface wiring.** Each surface's existing render function is extended, following the codebase's established `data-ack`-style delegation pattern (`renderAlerts`'s `data-ack="${key}"` + a post-render `querySelectorAll('[data-ack]')` wiring loop is the direct precedent):

- **Alerts**: `renderRow` gains a second button, `data-explain="${key}"`, next to the existing Ack button, rendered for every non-resolved alert regardless of role (Ack is role-gated, Explain is not). A click resolves the alert by key from the already-in-scope alerts array and calls `openExplainDialog(formatAlertForExplain(alert), 'alert', alert.title)`.
- **Confidence**: `renderDrawerConfidence` conditionally renders one Explain button in the confidence card (not per-factor) when `confidenceClass(data.score) !== 'excellent'`. Click calls `openExplainDialog(formatConfidenceForExplain(data), 'confidence', inst.name)`, where the formatter serializes score/label/each factor's label+reason+earned/maximum — the same data already rendered into `#drawer-confidence-factors`.
- **Audit**: `refreshAudit`'s row template gains `data-explain-audit="${index}"` on failure rows only. Since audit rows aren't currently cached in a module-level variable (unlike alerts/confidence, which are already held in existing state), a new module-level `let lastAuditRows = []` is set each time `refreshAudit` fetches, and the click handler resolves by index into it.
- **Updates**: `loadUpdatesCenter`'s three row-builders (daemon, image, guestUpdates) each gain an Explain button only on flagged rows, following the same `imageFreshnessCache`-style precedent already in this function — the existing per-row data objects (`daemonEntries`, `imageRows`, `guestUpdateRows`) become module-level caches the same way, keyed consistently with how each table already keys its rows (server id / instance name).

**Formatters.** Four small pure functions (`formatAlertForExplain`, `formatConfidenceForExplain`, `formatAuditEntryForExplain`, `formatUpdateRowForExplain`) build the plain-text `text` sent to the API from data the app already has in memory — no new API calls, no new fields fetched from the backend.

**Disclosure text.** One static sentence, matching the existing Logs dialog's wording ("Explanations are generated by \<provider\>'s API — content is sent for processing"), added once per surface: the Health/Alerts panel, the instance drawer's confidence card, the Audit center, and the Updates center — each gated on `assistantEnabled` the same way `#logs-explain-note` already is, and visible whenever the panel/dialog is open, not only after a click.

## Error handling

Identical to the existing Logs Explain path, since all four surfaces funnel through the same `openExplainDialog`: a disabled/unconfigured provider surfaces as the existing 501 message; a network or provider error renders "Unable to generate an explanation: \<message\>" in the dialog body; nothing is left as an unhandled rejection.

## Testing

- `lib/assistant.js`: unit tests confirming each of the four new `SYSTEM_PROMPTS` keys resolves to its own prompt (mirrors the existing `log`-kind test), plus a check that an unrecognized kind still falls back to `DEFAULT_SYSTEM_PROMPT` (regression-proofs the fallback this whole design relies on).
- No DOM/interaction test harness exists for `public/app.js` (established fact from prior work this session) — `test/static.test.js`'s markup-string assertions gain entries for the new `#explain-dialog` and the new disclosure sentences/button markup, consistent with how every other frontend feature in this codebase is covered.
- Live verification (via `kubectl port-forward`, same limitation as all prior Jarvis/UI work — no browser automation available in this environment): confirm each of the four Explain buttons appears only under its scoped condition (non-resolved alert; confidence below Excellent; audit failure; flagged update row), and that a real explain round-trip renders correctly in the shared dialog for at least one surface.
