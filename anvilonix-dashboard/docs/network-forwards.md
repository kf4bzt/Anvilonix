# Network port forwards

Open **Infrastructure → Resources**, pick a managed bridge or OVN network, then
choose **Port forwards**. Incus forwards traffic that arrives on a *listen
address* and port to a target address and port on that network.

- **The list** shows every rule: listen address, protocol and port, the target, and (on a cluster) the member that owns a bridge forward.
- **Add a forward:**
  - Enter the listen address, protocol, listen port, target address, target port and an optional description.
  - On a cluster, pick the member for a bridge forward. OVN forwards take no member.
  - The review shows whether this creates a new forward or adds a rule to the existing forward for that address.
  - It names the instance that currently reports the target address, or warns if none does.
  - It refuses a protocol and port that are already forwarded.
- **Remove…** reviews the removal of one rule. If it is the last rule on its listen address, the whole forward is deleted, and the review says so.

Each change requires typing the rule (for example `192.168.1.50 tcp/8080`). It
runs as a recorded operation. Before running, the operation checks that the
forward for that listen address is unchanged since the review; afterwards it
checks that the rule is present or gone. A change made elsewhere in the meantime
stops the operation for review instead of overwriting it.

Rules use single ports. Port ranges created with the Incus CLI are listed but
cannot be edited here.

## Incus Control changes

Control's previous forward routes did not match the Incus API:
- Create sent a flat body without the listen address.
- Delete referenced an undefined variable.
- Listing read fields Incus does not return at the top level.

Control now addresses forwards by listen address, using `lib/forwardForm.js`
and fixed client calls:
- `POST /api/servers/:id/networks/:name/forwards` with `{listenAddress, protocol, listenPort, targetAddress, targetPort, description?, target?}` adds one rule. It creates the forward when the address is new, otherwise it appends the rule; a duplicate protocol and port is refused with 409.
- `DELETE /api/servers/:id/networks/:name/forwards/:listenAddress/:protocol/:listenPort[?target=member]` removes one rule, and deletes the forward when nothing remains.
- `GET …/forwards` returns `{listenAddress, description, defaultTarget, location, ports[]}`.

Control's own Network Forwards screen uses the same routes and now asks for the
listen address. **Deploy Control before Dashboard.**

## Not ported

Control's load balancers are not ported. Each backend target becomes an Incus
proxy device on the same listen port, which cannot bind more than once, and the
proxy software in the container is never configured, so traffic is never
balanced. The Anvilonix Gateway already publishes HTTP services. Whether to
redesign load balancing or remove the Control feature is still open; the parity
allowlist records the routes as not ported.

Code:
- Dashboard: `lib/networkForwards.js`, the forward routes in `lib/native.js`, and the Port forwards dialog in `public/workspace/native-ui.js`.
- Control: `lib/forwardForm.js`, `lib/incusClient.js`, `routes/resourceMgmt.js` and `public/ui/forwards.js`.

Tests: Dashboard `test/network-forwards.test.js` and `browser-tests/network-forwards.spec.mjs`; Control `test/forward-form.test.js`.
