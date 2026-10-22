# Native managed bridge edit and delete — 2026-10-22

Infrastructure → Resources → a managed bridge → **Edit bridge** / **Delete bridge**. Each change gets a five-minute review bound to the administrator session and connection, exact network-name confirmation, a durable operation ID and per-network serialization.

Scope:
- Standalone servers and networks that are managed bridges reporting `Created`. Clustered servers stay in Control.
- Edit covers description, IPv4 NAT and MTU only. Addressing and DHCP changes disrupt running guests and stay in Control. NAT cannot be changed on a bridge without an IPv4 gateway. An MTU cannot be cleared, only changed. Running guests keep their settings until they renew leases or restart.
- Delete requires that Incus reports no instances or profiles using the bridge. This is checked at review and again immediately before the write, along with every reviewed setting; any difference stops the operation as needs-attention and nothing is retried or replayed.
- The description is always sent explicitly, because Control's update would blank it otherwise.

Dashboard calls Control's existing admin-only network update/delete routes; no Control change or new credential. See `lib/networkChanges.js` and `test/network-changes.test.js`.
