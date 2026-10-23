# Security review of the new routes — 2026-10-22

Scope: every route, dialog and ticket flow added in this series across Dashboard, plus the new Backups, Deploy and Control routes (`workspace-policies`, `-backup-deletion`, `-targets`, `-identity`, `-accounts`, instance rename). Method: reading the code, plus new automated checks that fail if the properties below stop holding. This is a code review, not a penetration test, and it did not re-audit older code.

## Fixed in this review

1. **Anonymous callers could have 256 KB parsed** (low). The larger JSON limit for template import was chosen before the session check, so an unauthenticated POST to `/api/workspace/templates/preview` was parsed at 16× the normal limit. The cookie session now runs first and the larger limit applies only to a signed-in session (`app.js`). Test: `custom-templates.test.js`.
2. **Scoped codes were accepted as browser sign-ins** (defense in depth). The shared `sso-client.js` redeemed any valid code for an interactive login. Scoped codes (`account-management`, `destination-management`, …) never leave server-to-server calls, so this was not exploitable, but a leaked one would have logged someone in. All five identical copies (Dashboard, Backups, Deploy, Control, Monitoring) now reject any code that carries a scope. Test: `dashboard.test.js`. **Only the Dashboard, Backups and Deploy sources take effect once those images are rebuilt; Control and Monitoring pick it up on their next rebuild.**
3. **Destination credentials stored every key in the request** (low). Backups encrypted whatever object arrived as `secret`. It now keeps only `accessKey`, `secretKey` and `sessionToken`, and clears its connection-test timer. Test: `workspaceTargets.test.js` (includes a `__proto__` key). Takes effect when Backups is rebuilt.

## Checked and holding (with the automated check that keeps them true)

- **Default deny.** All 103 declared workspace routes answer 401 anonymously and 403 to a viewer, and a viewer causes no call to Control beyond the identity check. The route list is parsed from the source, so a new route is covered automatically. (`route-authorization.test.js`)
- **Ticket model.** Codes are 256-bit, audience-bound, 30-second and single-use; each workspace action requires its own scope and a local administrator account in the target app; a normal sign-in code carries no scope and cannot be used on these routes.
- **Role is re-read on every request**, and the read-only dashboard is cached separately, so a demotion cannot serve cached administrator data.
- **XSS.** Hostile names, roles, endpoints and error text pass through user management, destinations, identity audit, connection check and backup policy as text; a deliberate un-escape makes the test fail, so it is sensitive. (`ui-escaping.test.js`)
- **CSRF.** Mutations need a same-origin `Origin`/`Sec-Fetch-Site`, the session cookie is `SameSite=Lax`, `HttpOnly` and `Secure` in production, and there are no state-changing GET routes (the one background write on `GET /api/dashboard`, reconciliation, only reads Incus and updates job records).
- **Passwords and secrets.** Passwords and S3 keys are never stored or logged by Dashboard (tests read its data files), never returned, and absent from every audit line; Backups and Deploy hash on receipt; new accounts get a discarded random password.
- **Injection and traversal.** Every identifier that reaches a path, key or command is regex-validated at the boundary (instance, pool, network, profile, backup, user names), local archive deletion goes through `safeJoin`, profile/config/device keys cannot start with `_`, and no new code uses `eval`, `Function` or `child_process`.
- **Dependencies.** `npm audit --omit=dev`: Dashboard 0 and Deploy 0 findings. Backups has 4 moderate findings in existing packages (`stream-json` DoS and prototype pollution, `decode-uri-component` DoS via `minio`); none is reachable from the new routes, and the fix is a breaking upgrade, so it is left for a deliberate change.

## Accepted by design (documented, not hidden)

- **Administrators can make servers call out.** The alert webhook URL (Control) and the S3 endpoint (Backups) are fetched server-side, with no private-address filtering; S3 error codes could be used by an administrator to probe the network. This is the reach they already had in Control and Backups.
- **Template cloud-init runs as root** in the new instance. Import shows the full text and needs the template id; the deploy review shows it again.
- **Plain HTTP is allowed** for webhooks and S3 endpoints (lab receivers), with a warning.
- **Password resets do not end sessions.** Deletion does at the next request; Deploy sessions are tied to the username, so a deleted-then-recreated username can reuse an older cookie until it expires.
- **No rate limiting** on the administrator-only password endpoints (sign-in itself is limited).
- **Username matching differs between apps.** Backups and Control match case-insensitively, Deploy exactly. A Control administrator could create `Alice` while `alice` is a more privileged local account in Backups; workspace sign-in would then use that local role. Creating Control users is already an administrator power, so this is low, but if you ever allow non-administrators to create accounts, make matching consistent first.

## Not covered

Older Backups, Deploy, Control and Monitoring code; the Gateway and console/SPICE bridges beyond the route gate; TLS and proxy configuration; Kubernetes RBAC and secrets handling; and any live testing against your real servers. The browser verification plan in `deploy/VERIFY-ALL.md` is still outstanding and complements this review.
