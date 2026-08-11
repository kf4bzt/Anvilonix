# Responsiveness Phase 1

This build is based on Incus Control v0.2.0-alpha.30 and intentionally does not bump the official application version.

## Changes

- Added `GET /api/servers/:serverId/dashboard`, a consolidated dashboard snapshot endpoint.
- Reuses one collection pass for instances, host resources, storage pools, networks, profiles, local images, server version, and confidence inputs.
- Dashboard polling now consumes the consolidated snapshot instead of independently requesting instances, health, resources, images, and confidence.
- Added a refresh-in-flight guard so slow Incus responses cannot cause overlapping dashboard refreshes.
- Replaced fixed `setInterval` polling with completion-aware `setTimeout` scheduling.
- Background browser tabs back off from 10-second polling to 60 seconds and refresh immediately when visible again.
- Existing standalone API endpoints remain available for compatibility with other views and integrations.
- Existing in-place instance-row reconciliation remains unchanged.

## Verification

- JavaScript syntax checks pass for `public/app.js`, `routes/dashboard.js`, and `server.js`.
- Targeted regression tests pass for workload refresh behavior and confidence/overview logic.
- A complete `npm test` run could not be used as the final gate in the review container because its dependency installation was incomplete (`supertest`/`express` were unavailable). This is an environment/dependency issue rather than a discovered application regression.

## Suggested test focus

1. Open Dashboard and leave it running for several minutes.
2. Start/stop/restart workloads and confirm rows update without flashing.
3. Confirm Infrastructure Confidence and workload confidence still update.
4. Check Network/Storage/Profile counts and local image count.
5. Leave the tab in the background for over a minute, then return and confirm it refreshes immediately.
6. Test against a deliberately slow or temporarily unreachable Incus host and confirm requests do not stack.
