# Native managed bridge creation — 2026-10-13

> **2026-11-17:** The Control side of this feature was never committed: its helper sat
> unwired on `wip/unwired-features`, and no Control release built from `main` (alpha.33
> to alpha.55) had the `network-bridges` routes, so creation failed with "Request could
> not be completed". The helper and its tests are restored in Control and wired as
> `routes/networkBridges.js`; the release after 0.2.0-alpha.55 includes them. The
> validation records below describe the original hand-built images.

Infrastructure → Resources → Create managed bridge provides a five-minute review of a new bridge, explicit private IPv4 gateway (or none), DHCP, NAT and MTU. IPv6 is explicitly disabled in this first flow. Names are bounded to Linux interface length; description is bounded; usable private gateway CIDRs and boolean settings are validated. IPv4 none requires DHCP/NAT disabled. Defaults are none/disabled.

Control reads the direct Incus cluster/network inventories and fails closed on unavailable or incomplete membership, duplicate identities or offline members. It rejects existing network/host-interface names and CIDR overlaps with reported Incus network addresses. The inventory/intent revision is checked again immediately before creation. Overlap checks do not inspect LAN/VPN/Kubernetes/host routing tables; other administrators can race the check. A new bridge is local to each member, not an automatic cluster-wide Layer 2 network. Use separate routing or OVN for cross-host connectivity.

Cluster creation first submits pending definitions on each member, then finalizes shared settings, following https://linuxcontainers.org/incus/docs/main/howto/network_create/. Standalone creation submits once. The final read must report the named managed bridge Created. A partial or uncertain result is preserved for inspection; no automatic deletion, cleanup, retry or replay occurs. The older generic network route is unchanged. No instances/profiles are attached by this action.

Dashboard binds the reviewed spec to the current administrator session, connection endpoint/fingerprint, five-minute expiry and exact bridge-name confirmation. Changed browser fields cannot replace the reviewed intent. A durable operation ID prevents duplicate submission. Bridge creation is serialized per connection in Dashboard and in the new Control endpoint; this is not a global lock across other clients, connection aliases or processes. Both apps retain the existing single-process deployment model.

No credentials or RBAC are added. Control uses existing admin permissions, records preview/create audit events and applies existing TLS pinning/client-certificate rules. Dashboard uses the initiating user's Control session. Interrupted operations become needs-attention after restart and are not replayed.

Validation and live read/preview results are recorded below. No production network is created simply to test or demonstrate this feature.

Validation: all 1,360 Control tests and 95 Dashboard tests passed. Coverage includes subnet/name/MTU validation, offline/ambiguous membership, duplicate/overlapping networks, pending/final cluster sequencing, partial failure without cleanup/retry, stale inventory, exact confirmation, role/session binding, reviewed-value integrity and locking/release. Live validation uses read/preview only.

Images:
- incus-control: 192.168.1.174:5000/incus-control:bridge-networks-20261013-r1@sha256:766f8245ade04369de94a1ceb4a32f838d438380e5af92e9542a61c352e3bf6a
- anvilonix-dashboard: 192.168.1.174:5000/anvilonix-dashboard:bridge-networks-20261013-r2@sha256:a39250211a6ec5354f8ddcf30ec2f329ff4269e67fdc8dbb7e40a5de47eef9c2

Live authenticated validation passed: three cluster members, six network/host-interface rows, unchanged network inventory and operation history, 16 instances and 11 archives preserved. State protection active with zero stale apps; Control Synced/Healthy and original prune/self-heal policy intact. Browser verification passed after fresh sign-in: Resources → Create managed bridge opened the form with IPv4/DHCP/NAT disabled, and Review showed all three members and the expected pending/final plan. The review was cancelled without creating a network.
