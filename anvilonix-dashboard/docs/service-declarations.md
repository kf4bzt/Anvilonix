# Service dependency management

Administrators open **Topology → Manage service declarations** to create, edit or
delete declarations for the selected shared Incus connection. Selecting a service
node also offers **Edit service declaration** in its inspector.

A declaration has a label of 1–80 characters, an optional HTTP(S) URL, and 1–50
prerequisites. URLs cannot contain credentials, query strings or fragments, and
are never fetched by this workflow. The dependency picker includes known loaded
resources and other services. Filter it by resource/service name or type.

Each prerequisite points **to the declared service**. For example, declare an
Application that depends on its Database service, then a Proxy service that
depends on Application. These declared edges use the existing cobalt dashed
style. Observed configuration and inferred address matches retain their separate
styles and meanings. Declaring a relationship does not verify live traffic,
application health, redundancy or failover.

The editor excludes self-dependencies. It permits cycles between different
services because existing Control declarations permit them; topology and
maintenance reachability handle cycles conservatively. Existing references that
are missing or unconfirmed remain explicitly marked when editing. They may be
retained or removed, but new dependencies must come from the loaded known choices.

Saving first requests a **Review changes** screen showing before/after values and
warnings. The operator must type the exact resulting service label to confirm.
Deletion similarly requires the existing label and lists other declarations that
reference the service. Deletion does not cascade: those references remain and
appear unresolved until separately edited.

Changes affect declarations only. Instances, DNS, gateway routes, load balancer
configuration and host resources are unchanged. Successful operations reload the
graph so declared edges and subsequent maintenance previews use the saved state.
Closing a dialog or signing out cancels pending browser reads, not an already
accepted operation.

## Concurrency and operations

Dashboard loads a revisioned Control declaration inventory, a fresh bounded graph,
and the inventory again. A revision mismatch rejects inconsistent choice loading.
Reviews are bound to the login session, connection endpoint/certificate, selected
change and a five-minute expiry. The apply request carries only the review ID,
idempotency request ID and exact-label confirmation; client edits to the reviewed
payload do not change the saved operation.

Control compares the expected environment revision inside the declaration store’s
serialized mutation queue before create, update or delete. A change by another
browser/client invalidates a stale review, including a change between Dashboard’s
precheck and the Control write. Revisions cover the environment’s full declaration
set, so new incoming references also invalidate a pending deletion. Other
connections do not invalidate the revision. Legacy Control callers that omit the
optional expected revision retain their existing API behavior; Dashboard always
supplies it.

Accepted writes create durable operations. The reviewed service label is retained
and searchable in operation history; service URLs and dependency payloads are
not included in history summaries. Conditional conflicts, timeouts and
lost responses become **needs-attention** and are never replayed automatically.
Inspect Recent operations and current declarations before starting another change.
The editor waits briefly for completion and refreshes the graph on confirmed
success. Unfinished jobs follow the existing restart/reconciliation behavior.

Options and review responses omit arbitrary stored fields and reject invalid
stored declarations rather than returning their raw data. Dashboard supports up
to 300 declarations per connection, consistent with its graph inventory limit.
All routes require administrator access; mutation requests retain the existing
same-origin protection. Read responses use `Cache-Control: no-store`.

## Deployment and validation

Deploy **Incus Control and Dashboard together**, with Control first. Older Control
versions lack the revisioned inventory API; Dashboard fails closed with an update
message and offers no declaration writes.

Validation includes serialized concurrent writes, environment isolation, stale
create/update/delete HTTP requests, review binding and expiry, conditional races,
real Dashboard → Control CRUD, exact confirmation, unresolved incoming references,
uncertain outcomes, cancelled inventory reads, and 320/390/1440-pixel layouts.
