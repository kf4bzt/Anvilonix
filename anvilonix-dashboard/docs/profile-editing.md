# Native profile resource editing — 2026-10-13

Infrastructure → shared connection Resources → profile → Edit profile resources supports CPU limits, memory limits and description. Devices, cloud-init and every other configuration key are preserved server-side. Empty limit values remove only that profile limit. Editing does not restart instances.

Review shows exact before/after values and all reported instance references with projects. These are potentially affected instances: later profiles and local overrides can take precedence. VM resource changes may require a later restart. Preview is read-only apart from audit bookkeeping.

Dashboard holds the reviewed intent in a five-minute session-bound, connection-bound ticket. Apply requires the exact profile name, uses a durable operation ID and checks current Control administrator identity before execution. Browser-supplied changes cannot replace the reviewed intent. Repeated submission of the same operation ID does not repeat the upstream write. Uncertain outcomes are not replayed after restart.

Control re-reads the profile and references immediately before apply. Changed references or ETag reject the review; the Incus PUT carries If-Match so concurrent profile configuration changes fail atomically. References can still change after that final read: this is not a transaction locking profile assignment across the cluster. Incus ETags identify content, not object lifetime; deletion/recreation with identical content is not distinguished. Missing ETags, incomplete/unsupported references and invalid inputs fail closed. No blanket rollback is attempted because it could overwrite another administrator's work.

Incus concurrency documentation: https://linuxcontainers.org/incus/docs/main/rest-api/

No new RBAC or credentials are installed. Both routes are administrator-only. Control records profile preview/update audit events; Dashboard records operations without raw devices/cloud-init/settings. Reviews disappear on restart and require fresh sign-in. Existing profile editing in Control remains available.

Validation: all 1,353 Control tests and 78 Dashboard tests pass, including conditional HTTP headers, stale settings/reference rejection, privilege checks, preservation of unrelated secrets/devices, session/name binding, reviewed-value integrity and uncertain-write idempotency. Live validation uses read/preview only; no production profile changes are applied for testing.

Images:
- incus-control: 192.168.1.174:5000/incus-control:profile-limits-20261013-r1@sha256:5e664e588054b8975de4dafeae427df504e2ae0999ba3af69d23732aed2ee1fd
- anvilonix-dashboard: 192.168.1.174:5000/anvilonix-dashboard:profile-limits-20261013-r1@sha256:44c37ab9c4bb246984b7e966b573ba5252fbc1d28f9dff5a125cc4b9a1be0f48

Live validation passed against default: preview listed all 14 references, only the proposed description change appeared, and a second read confirmed the live profile/ETag/references unchanged. No apply was issued. Inventory remained 16 instances and 11 archives; state protection active with zero stale apps. Control Argo returned Synced/Healthy with original prune/self-heal policy. Both deployments Ready. Browser verification awaits fresh sign-in after restarts.
