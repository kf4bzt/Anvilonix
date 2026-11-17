# Load balancers

A load balancer is a small Debian container running **HAProxy**. Anvilonix
generates its entire configuration from what you enter, and HAProxy checks the
configuration before every reload. Open **Infrastructure → Resources → Load
balancers**.

## Using it

- **Create:**
  - Enter a name, a managed bridge or OVN network, and an optional static IPv4 address.
  - Add one or more **frontends**. Each has a name, mode (HTTP or TCP), listen port, balancing method (round robin, least connections or source address) and health check (HTTP path, TCP or none, plus an interval).
  - List the **backends**, one per line: `address:port`, optionally followed by a weight, for example `10.0.0.11:8080 50`. Write IPv6 as `[fd00::5]:80`. **Add backend** inserts an instance's current address.
- **Review:** shows the exact `haproxy.cfg` that will be installed, with its revision. For edits it also shows the current file. Type the name to confirm.
- **Creating** downloads `images:debian/12/cloud` and installs HAProxy with cloud-init, which needs outbound network access. The recorded operation follows provisioning until the new revision is live (at most 15 minutes) and reports backends that are DOWN.
- **Check health** reads HAProxy's own statistics inside the container: UP, DOWN, MAINT or no check for each backend. It also shows the state:
  - *Ready:* the live configuration matches.
  - *Provisioning:* cloud-init is still running.
  - *Live config differs:* someone changed the file inside the container.
  - *Failed:* cloud-init reported an error.
- **Edit:** the new file is written to the container and validated with `haproxy -c`. Only if it passes is it moved into place and HAProxy reloaded. A rejected file leaves the live configuration untouched, and the review shows HAProxy's error. An edit made in parallel is refused, because the change is bound to the revision you reviewed.
- **Delete:** bound to the container's UUID and load balancer label. The container is stopped and deleted. Port forwards that pointed at it are not removed.

## Reaching a load balancer

Clients on the balancer's network connect to `<balancer address>:<listen port>`
(the list shows the address). To publish a frontend beyond that network, add a
[network port forward](network-forwards.md) from a listen address to the
balancer's address and port. HTTPS termination is not part of a load balancer;
use the Anvilonix Gateway for published HTTPS services.

## Older load balancers

Records created by the previous design are listed as **Legacy**. That design
created a proxy device per backend on a shared port and never configured the
proxy software, so it could not balance traffic. Legacy balancers can be
deleted (the UUID is still checked) but not edited.

## Implementation

**Control:**
- `lib/loadBalancerSpec.js`: the validator, the deterministic renderer (whose SHA-256 is the revision), the cloud-init payload, fixed guest commands and health parsing.
- `routes/loadBalancers.js`: list, detail, `status`, `render`, create, update and delete. All writes are administrator-only.
- Guest commands are fixed. Only the base64 configuration produced by the renderer varies.

**Dashboard:**
- `lib/loadBalancers.js`: bounded views.
- The load balancer routes in `lib/native.js`: reviews and recorded operations.
- The UI in `public/workspace/native-ui.js`.

**Topology** maps balancer backends into its existing `backends[].targets` shape.

**Deploy Control before Dashboard.**

Tests:
- Control: `test/load-balancers.test.js`.
- Dashboard: `test/load-balancers.test.js` and `browser-tests/load-balancers.spec.mjs`.

Not in this version: TLS termination, ACL routing, multiple networks, high availability, and DNS-name backends.
