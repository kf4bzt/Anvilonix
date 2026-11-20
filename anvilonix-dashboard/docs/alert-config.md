# Native alert rule and digest configuration — 2026-10-22

Monitoring → Alert rules → **Edit rules** changes each rule's enabled state and threshold, and the digest schedule. Saving takes effect when Control next evaluates (its collection cycle).

Fixes in the existing viewer: it called `/api/alert-config`, which Dashboard never served, and nothing called its `load()`, so it always reported "Configuration unavailable". It now reads `/api/workspace/alert-config` (admin session, proxied to Control) on every refresh.

Validation is in Dashboard (`lib/alertConfig.js`) because Control stores whatever it receives: only the eleven known rules; `enabled` must be a boolean; percentage thresholds are whole numbers 1–100, GitOps drift hours 1–8760, digest interval 1–168. Rule objects are replaced whole, matching Control's shallow merge, so unrelated fields of a rule survive.

## Webhook management

**Where alerts go.** One destination receives Control's alert rules, backup failures, the digest and, since Monitoring 0.2.0, Monitoring's service checks (Monitoring posts them to Control with `MONITORING_TOKEN`, and Control delivers them; set `NOTIFY_URL` in Monitoring only to send its alerts elsewhere). Service-down alerts are critical.

**Formats:** ntfy (the default in the form), Slack, Discord and generic JSON. For ntfy, enter the topic URL (`https://ntfy.sh/my-lab-alerts` or a self-hosted server); Control publishes JSON to the server root with the topic, a title, a priority (critical 5, warning 4, info 3, resolved 3, digest 2) and a tag. Pick a hard-to-guess topic on a public server; for a protected topic use auth header `Authorization` and value `Bearer tk_…`.

**Minimum severity:** *Everything*, *Warnings and critical* or *Critical only*. A resolution follows the same rule as the alert it closes. Send test and the digest ignore it. Webhooks saved before this setting send everything.

Monitoring → Alert rules → Notifications can add, replace, remove and test the alert webhook. Webhook URLs are often secrets (Slack and Discord tokens live in the path) and Control fetches them server-side, so: the URL and auth value are never shown after saving, only the host, format and auth header *name*; leaving the URL blank keeps the current one; the auth value is write-only and is stored encrypted by Control (it needs `BACKUP_SECRET`, otherwise Control answers 501). Saving or removing needs the exact webhook host typed.

Safeguards in Dashboard: only `http(s)` URLs up to 2048 characters with no embedded credentials or fragment; plain HTTP is allowed (LAN receivers) but the save warns that alert text and the auth value cross the network unencrypted; the auth header name is restricted to simple header-name characters and cannot be `Host`, `Content-Length`, `Content-Type`, `Transfer-Encoding`, `Connection`, `Cookie` or `Upgrade`; the auth value cannot contain control characters and needs a header name. Control keeps a stored secret when none is sent, so **changing the destination host without entering a new auth value is applied as remove-then-set**: the old token is never sent to a different host (briefly there is no webhook between the two writes).

**Send test** posts one clearly labelled test alert through Control and reports Control's failure reason, such as `webhook responded 404`. It does send a real message to the destination. Control's "send digest now" is still only in Control. There is no SSRF filtering: an administrator can point Control at any host it can reach, including private addresses; that is the same reach Control's own settings page already gives them.

Code: `webhookChange` in `lib/alertConfig.js`, `/alert-config/webhook` routes in `lib/native.js`, the Notifications panel in `public/workspace/alert-rules-ui.js`, tests in `test/alert-config.test.js`. Deploying needs only the Dashboard image.

Rule and digest edits apply immediately with no review step or operation record, since they change no infrastructure and are easy to reverse; Control's own audit applies. Concurrent edits are last-write-wins per rule.
