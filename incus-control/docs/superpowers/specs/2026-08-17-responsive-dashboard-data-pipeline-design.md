# Responsive Dashboard Data Pipeline — Design Spec

## Problem

The dashboard refreshes every ten seconds by independently loading instances, health, resources, local images, confidence, alerts, and recovery information. Those browser requests fan out into overlapping Incus calls: instance and host data are fetched more than once, storage pools are assembled more than once, and snapshots may be listed once for confidence and again for recovery. The interval can overlap when a refresh takes longer than ten seconds, continues while the page is hidden or another workspace is active, and has no standard upstream request deadline.

This makes perceived latency and Incus load grow with the number of workloads even though most dashboard data describes one coherent point-in-time view.

## Scope

This phase delivers four related improvements:

1. A single server-side dashboard snapshot that gathers shared Incus data once and derives dashboard, confidence, and recovery projections from it.
2. A short-lived, per-server cache that coalesces concurrent snapshot requests.
3. A non-overlapping, visibility-aware browser polling loop that only runs while a dashboard or workload view is active.
4. Standard connect/response deadlines for ordinary Incus API calls.

Asset splitting, xterm lazy loading, immutable asset names, frontend module decomposition, TLS connection reuse, and fleet-wide concurrency limits are intentionally deferred. They have independent deployment and security considerations and should be implemented as later phases after this phase is measured.

## API

Add an authenticated endpoint:

`GET /api/servers/:serverId/dashboard-snapshot`

The response has one stable envelope:

```json
{
  "generatedAt": "2026-08-17T12:00:00.000Z",
  "instances": [],
  "health": {},
  "resources": {
    "networks": 0,
    "pools": 0,
    "profiles": 0,
    "localImages": 0
  },
  "confidence": {
    "infrastructure": {},
    "workloads": []
  },
  "recovery": {}
}
```

`recovery` is keyed by instance name. Each value contains the normalized snapshots, backup schedule data already returned by the current snapshot route, and the inputs needed by the existing frontend recovery-score functions. Existing specialist endpoints remain available for drawers, centers, manual refreshes, tests, and backward compatibility.

The endpoint returns a normal exposed `404` for an unknown server. If the Incus server cannot provide the essential instance list, it returns the existing safe upstream error. Optional projections such as images, profiles, or one workload's snapshots degrade to empty or unavailable values without discarding otherwise useful dashboard data.

## Snapshot assembly

Create `lib/dashboardSnapshot.js` as the orchestration boundary. It receives an Incus client, the registry server record, guest-update state, backup-store access, and a clock. It performs the following work:

- Fetch instances, host resources, storage-pool definitions, networks, profiles, local images, and cluster metadata with bounded parallelism.
- Fetch each storage pool's usage once.
- Fetch each instance's snapshots once, with a small per-server concurrency limit rather than unbounded `Promise.all`.
- Normalize the shared data with existing helpers from `instanceView`, `health`, `snapshot`, and `confidenceEngine`.
- Calculate workload and infrastructure confidence from the already-fetched instance, host, snapshot, update, and placement data.
- Produce recovery input from the same normalized snapshots rather than issuing a second request.

The existing `evaluateServerConfidence` flow will be refactored to consume this shared assembly or its normalized inputs. Confidence formulas remain unchanged. This phase changes orchestration, not scoring behavior.

## Cache and request coalescing

Create `lib/dashboardSnapshotCache.js`, an in-memory per-process cache with these semantics:

- Keyed by server ID.
- Fresh for ten seconds by default.
- Stores the resolved value and its generation timestamp.
- Stores an in-flight promise while a refresh is running; concurrent callers await the same promise.
- Never replaces a last-known-good value with a rejected refresh.
- Does not silently serve stale data from this endpoint after a failed refresh; the request receives the error. Last-known-good storage is retained for a later stale-while-error policy, but that policy is out of scope for this phase.
- Supports `invalidate(serverId)` and `clear()`.

Relevant mutation routes invalidate the server snapshot after successful instance actions, instance creation/deletion, snapshot creation/deletion/restore, snapshot-schedule changes, and resource mutations. Cache expiry remains the fallback for mutations outside this process.

This design targets a single application replica. Cross-replica cache coherence is explicitly out of scope; the ten-second TTL bounds divergence when more than one replica is deployed.

## Browser polling

Replace `setInterval(refreshDashboard, 10000)` with a self-scheduling controller:

- At most one dashboard refresh is in flight.
- The next timer is scheduled only after the current refresh settles.
- Polling pauses when `document.hidden` is true.
- Polling pauses when Fleet, Cluster, Recovery, Jarvis, or a full-screen center is active.
- Returning to a visible dashboard/workload view triggers an immediate refresh if the last successful snapshot is at least ten seconds old.
- Failures use bounded exponential backoff: 10, 20, 40, then 60 seconds. A successful refresh resets the interval to ten seconds.
- Manual refresh bypasses the browser freshness check and requests a server-side refresh using `?refresh=1`; this still coalesces with an already-running server refresh.
- Changing servers aborts or ignores the prior browser request so stale data cannot overwrite the newly selected server.

`refreshDashboard` consumes the new envelope, updates all related state, and schedules one render pass. Alert polling remains independent because alerts are produced by a background evaluator and are not server-dashboard snapshot inputs.

## Incus request deadlines

Ordinary JSON Incus transport requests receive configurable deadlines with production defaults:

- Eight seconds to establish the connection and receive response headers.
- Thirty seconds total for ordinary API responses.
- Existing long-running operation wait behavior remains unchanged.
- Backup export retains its separate long streaming timeout.

Timeout errors are exposed as safe `502` upstream errors and destroy the request/socket. Timer cleanup occurs on resolve, rejection, or abort. The design does not add keep-alive connection reuse; fingerprint verification behavior remains unchanged.

## Observability

The snapshot endpoint reports a `Server-Timing` header with total assembly time and whether the result was a cache hit, coalesced request, or new generation. Request logs continue to report total HTTP duration. No instance names, addresses, or secrets are added to performance logs.

The browser records the snapshot's `generatedAt` value and displays the existing “Updated” timestamp from server generation time rather than local request completion time.

## Testing

Tests are added before implementation and cover:

- Snapshot assembly fetches instances, pools, resources, and snapshots once per generation.
- Snapshot failures degrade optional sections but reject when the essential instance list fails.
- Snapshot-derived confidence matches the existing confidence evaluator for identical inputs.
- Recovery and confidence share the same snapshot result.
- The cache returns a fresh value, regenerates after TTL expiry, and coalesces concurrent requests.
- Failed regeneration does not poison the cache or its promise chain.
- Successful mutations invalidate only the affected server.
- The endpoint enforces authentication and unknown-server behavior.
- Polling never overlaps, pauses while hidden or outside dashboard/workload views, resumes immediately when stale, backs off after errors, and ignores an obsolete server response.
- Transport deadlines destroy a stalled request, return a safe error, and do not affect backup-stream timeouts.

The complete Node test suite, syntax checks, lint task, and Docker build are run before deployment. A manual production-like check records request counts and dashboard refresh duration with multiple instances before and after the change.

## Success criteria

- One browser request supplies the live dashboard state previously assembled by the separate instance, health, resources, images, confidence, and recovery requests.
- Within one snapshot generation, each instance's snapshots and each storage pool's usage are fetched at most once.
- A slow refresh cannot overlap the next scheduled refresh.
- Hidden or non-dashboard views generate no dashboard polling traffic.
- A stalled ordinary Incus request terminates within the configured deadline.
- Existing confidence and recovery results remain semantically unchanged.
- Existing specialist endpoints and all current tests remain compatible.
