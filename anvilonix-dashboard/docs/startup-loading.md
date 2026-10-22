# Workspace startup loading fix — 2026-10-13

Observed a healthy Dashboard pod with no restarts while the browser remained on Connecting your workspace. One public HTML request timed out with zero bytes; later public assets/session reads succeeded, while direct LAN reads were fast. Public routing/transient network delays remain an external availability factor; this does not establish a persistent proxy fault.

The old startup graph eagerly imported the SPICE display client and deferred xterm scripts, then awaited the optional template catalog before session discovery. These unrelated resources could delay or block sign-in. Console modules now load only on demand; xterm assets load only when a terminal opens, in dependency order with shared in-flight loading and bounded failures. SPICE transport/tickets and privileges are unchanged.

A small startup module provides a 20-second recovery view if the application module graph fails to start. Optional catalog loading runs in the background with an eight-second deadline. Session requests have 15-second deadlines; live snapshot reads have a 60-second deadline and other workflows retain a 90-second budget. JSON parsing is bounded by the same abort signal. First snapshot failure shows an explicit Retry live data panel rather than retaining an indefinite Connecting placeholder. Existing snapshots are labeled stale on refresh failure. Timed-out mutations are never retried and completion is unconfirmed.

All 92 Dashboard tests passed, including request aborts, uncertain mutation handling, HTTP session errors, invalid proxy payloads, module deadlines and on-demand terminal dependency loading. API/static startup behavior and browser checks are recorded below. No instances or backups are changed by startup checks.

Image: 192.168.1.174:5000/anvilonix-dashboard:loading-fix-20261013-r1@sha256:e1c87cffe3328b832fc5fc01d210c188bdf324c4f2056d400454f5701bb2a251

Live verification: after rollout, the previously stalled browser reached the normal sign-in screen on a fresh reload (reload/wait/state tool completed in 1.3 seconds). Authenticated API checks passed for container and VM cloud-init previews; three documents preserved, operation history unchanged, 16 instances and 11 archives intact. The pod is Ready with no restarts. Public-route delays may still occur; the new loading recovery path addresses stalled application startup.
