# Gateway route health UI — 2026-10-16

The Gateway screen now includes an on-demand route health and certificate table,
with sequential Check all applied routes, authentication/access challenge labels,
30-day expiry warnings, explicit HTTP-only status and five-minute stale labeling.
Checks use the existing administrator-only endpoint, forward no credentials,
follow no redirects and never allow probing disabled or unapplied routes.
Results are browser-session memory only. There is no background schedule,
persistent check history, per-request error-log collection or independent backend
readiness probe in this release.

Focused validation: 45 Gateway and presentation-model tests passed. Live checks
of 11 applied routes yielded nine responding routes and two expected 401
challenges (Monitoring and Longhorn). All ten HTTPS certificates verified and
expire in January 2027. Hubble retains its existing HTTP-only route. The separate
public WAN path was previously operator-verified and is not inferred from these
LAN checks.

Deployed UI-only image:
192.168.1.174:5000/anvilonix-dashboard:gateway-health-20261016-r2@sha256:792bf4918084b472ac2ac451994ab8842e8ad543ef6c0d33ba8d1da374ca026c

Exact previous image retained for rollback:
192.168.1.174:5000/anvilonix-dashboard:control-recovered-20261016-r1@sha256:214a5db4fba6afe378ac6c2c3d298eea0ba12ba5b4c946fb882bb49011752340

gateway-ui.js, gateway-health.js and the minimal gateway.js TLS connection fix
were layered onto the deployed base. Repeated TLS checks now use a fresh agent
to avoid resumed sessions omitting peer certificate information. Certificate
verification and private CA scope remain unchanged. Two consecutive live cycles
verified all ten certificates and reached all eleven enabled routes.
The existing Kustomization image reference was updated without applying its
older deployment resource definition. No Gateway routes, ingress permissions,
secrets or backup policy changed. Dashboard rollout briefly waited for its
Longhorn volume to move nodes; the final rollout succeeded. Browser sign-in is required following restart. The health panel was verified
in the signed-in browser: 11/11 checked, 10/10 HTTPS certificates verified,
zero connection/HTTP failures and zero certificates expiring within 30 days.
Both protected services displayed Authentication required; the disabled pilot
was skipped. Certificate expiry dates appeared correctly after repeated checks.
