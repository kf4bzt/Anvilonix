# Dependency-aware alert context

Open **Topology → Map**. **Show alert signals** adds numbered badges to resources
with directly mapped active alert records. Red denotes critical signals, amber
warning signals and blue informational signals. Grey/dashed badges indicate
unconfirmed freshness or incomplete coverage. The badge does not change the
workload's separate reported Running/Stopped state.

Select a resource to see **Alert context** in its details:

- **On this resource:** active records matched by environment, rule and exact
  resource subject.
- **On prerequisites:** records on upstream resources connected by the loaded
  dependency paths. Each shows its originating resource, path and evidence kind.
  **Include inferred paths** remains an explicit opt-in; inferred paths are
  excluded by default.

Related signals are investigation context, not proof of an outage or its root
cause. No propagation changes alert severity, assigns health scores, or asserts
that every dependent is unavailable. Badges count direct records only. Existing
potential-impact previews continue to describe dependency reachability.

## Topology Health tab

**Topology → Health** replaces the old placeholder with resource signals,
environment-level signals and unmatched records. Resource cards show potential
dependent counts on observed/declared paths and an **Inspect resource on map**
button. **Refresh topology and signals** collects the topology again and rereads
the cached alert source. It does not force a new evaluator cycle. **Open alert
feed** opens the existing feed and retains that feed's existing role controls.

The topology and alert-context requests are independent. A failed alert lookup
leaves the map available with health unknown. A failed topology request can still
show cached environment alerts; resource records without a loaded exact match
remain unmatched. No placeholder resource is invented just to display an alert.

## Exact mapping and scope

- `instance-down` and `instance-disk-pressure` map to the exact workload name.
- `storage-pressure` maps to the named pool.
- `member-down` and `member-memory-pressure` map to the named member.
- `member-storage-pressure` uses the `member/pool` subject and attaches to that
  member. It is not treated as failure of a shared cluster-wide pool, and does not
  imply that workloads on other members depend on the affected member.
- `server-unreachable`, `incus-outdated` and `incus-version-mismatch` with an empty
  subject remain environment-level records. An unreachable registered API is not
  automatically attributed to an individual physical host.
- Unsupported rules, missing resources and GitOps drift identifiers remain
  unmatched. Titles/messages are never parsed to guess a workload name.

If a workload's creation time is later than an alert's last observation, it is
not matched as the same workload. Otherwise a name match still does not prove
incarnation identity; alert records do not carry a workload UUID.

## Freshness and uncertainty

The view reads the **existing** alert evaluator's durable records, not live guest
or application probes. Its source reports when the last complete evaluator cycle
started and completed. Provenance is recorded only after a successful full cycle,
and is only attributed to server IDs included in that cycle. New environments
and old stores without provenance show evaluation time as unknown.

The conservative display reference is **three minutes from evaluation start**,
not from reading the file. Older records are stale. Missing timestamps, clocks
more than one minute ahead, partial projections and failed reads are explicit.
A 15-second UI age check updates source age/badges when that classification changes;
it does not poll Incus or move the graph camera or world positions. Explicit
refresh can collect a new topology, as before.

No alert records is not proof of health: rules can be disabled, records can be
acknowledged or stale, dependencies can be missing, and application health is not
tested. Stale records remain visible for investigation. Historical/resolved
backup failures are not relabelled as active availability failures.

## API, persistence and validation

`GET /api/servers/:serverId/topology/alert-context` is signed-in, read-only and
non-cacheable. It returns `schemaVersion: 1`, source status, read/evaluation times,
a message where appropriate, and selected-environment active records with only
key, rule, subject, severity, title/message and observation times. It does not
return alert/webhook configuration, credentials, history payloads or raw store
errors. Invalid records produce partial coverage. A five-second source deadline
and six-second browser deadline preserve the rest of the topology on failure.

Evaluator provenance is an additive field in the existing alert data file. The
existing `/api/alerts` response shape and alert rules, notification, deduplication,
acknowledgement and resolution behavior remain unchanged. Read-only topology
views do not send notifications, acknowledge alerts, restart workloads or alter
maintenance reviews. Optional alert context is separate from the topology
snapshot used by guided-action validation.

Node tests cover rule/subject mapping, shared-pool scope, inferred paths,
incarnation uncertainty, age classification, safe projection, deadlines,
evaluator provenance and API authorization/isolation. Browser tests use synthetic
alerts to verify badges, Health inspection, stale/unavailable states, failed graph
retrieval, no mutations, and stable map positions/zoom.
