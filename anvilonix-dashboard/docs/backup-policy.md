# Source-wide backup policy — 2026-10-22

Protection → Protection schedules → **Backup policy · <source>** reviews and applies the Backups engine's per-source default schedule. A policy gives every instance on that source that has no schedule of its own a copy of one schedule, and keeps those copies in sync. Instances with their own (instance-level) schedule are never changed; policy-created schedules are overwritten when the policy changes and paused, not deleted, when it is disabled.

The flow matches schedules: Dashboard checks the Control administrator session and that the source matches one Incus connection by endpoint and fingerprint, then mints a single-use, 30-second, audience-bound `schedule-management` code. Backups redeems it and checks its own persisted operator/admin role on every call. Actions: `options` (current policy and instance count), `preview` (validated proposal plus per-instance impact: created, updated, paused, kept), `apply`.

Apply needs the exact source name and the preview's revision, a hash of the current policy and every instance's schedule origin and state; any concurrent change rejects the apply and requires a fresh review. Applying does not run or prune backups, and files and run history are untouched. Impact lists show up to 200 names each, with counts.

Scope: local-only and local-plus-additional-target schedules. S3-only and paired-data schedules are refused, as in Backups' own policy route, because they need per-instance review. Not recorded: there is no audit row for policy changes (schedules have one); the Backups route does not record the acting user beyond the role check. Last-write-wins applies only until the revision check, which closes that gap per review.

Code: Backups `routes/workspacePolicies.js` (new, registered in `server.js`, tests in `test/workspacePolicies.test.js`); Dashboard `lib/protection.js` (`/policies/:action`), `app.js` (`policyRequest`), `public/workspace/native-ui.js` (`sourcePolicy`). **Deploying this needs both the Backups and Dashboard images.**
