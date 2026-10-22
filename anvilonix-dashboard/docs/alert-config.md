# Native alert rule and digest configuration — 2026-10-22

Monitoring → Alert rules → **Edit rules** changes each rule's enabled state and threshold, and the digest schedule. Saving takes effect when Control next evaluates (its collection cycle).

Fixes in the existing viewer: it called `/api/alert-config`, which Dashboard never served, and nothing called its `load()`, so it always reported "Configuration unavailable". It now reads `/api/workspace/alert-config` (admin session, proxied to Control) on every refresh.

Validation is in Dashboard (`lib/alertConfig.js`) because Control stores whatever it receives: only the eleven known rules; `enabled` must be a boolean; percentage thresholds are whole numbers 1–100, GitOps drift hours 1–8760, digest interval 1–168. Rule objects are replaced whole, matching Control's shallow merge, so unrelated fields of a rule survive.

Not editable here, deliberately: the webhook. Webhook URLs are often secrets and are fetched server-side by Control, so URL, flavor, auth header and secret stay in Control. Dashboard shows only the webhook host and flavor, never the URL path or auth header. Test-alert and send-digest-now also stay in Control.

Edits apply immediately with no review step or operation record, since they change no infrastructure and are easy to reverse; Control's own audit applies. Concurrent edits are last-write-wins per rule.
