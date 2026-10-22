# Publish deployments through Gateway

Ready web deployments can start Gateway configuration from Deploy history or
from their instance's Deployment tab. The workflow suggests the actual app
access IP and mapped port, links the exact Control connection/instance, and
suggests an instance-name hostname in the configured Gateway DNS zone.

The action appears only when the deployment is created/deployed, readiness is
ready, its exact instance is Running on a reachable Control connection, and its
app URL identifies an allowed private IPv4 HTTP/HTTPS endpoint. CLI-only,
deleted, unready and unmatched deployments continue to use the manual Gateway
route workflow where appropriate. HTTPS backends require an explicitly reviewed
certificate hostname; certificate verification is not bypassed.

An existing route for the same instance or exact backend directs the user to
Gateway rather than creating a duplicate, including when that route is disabled.
Suggestions never edit an existing route automatically. Otherwise the existing
route form, server validation and instance identity-bound review create a draft.
After saving, the UI opens Gateway for a separate reviewed engine apply. Public
DNS is still configured separately. The entire hostname proxies to the backend;
a path in the app access URL does not restrict which backend paths are exposed.

No DNS records, credentials, network permissions or automatic traffic applies
were added. No new backend API was needed. The prior health/certificate checks
remain available after applying a route. This is an explicit publishing shortcut,
not unattended DNS provisioning or an automatic readiness-to-publication job.

Validation: 51 focused Gateway, health and publishing tests passed. This includes
wrong connection/instance state, invalid endpoint classes, credential-bearing
URLs, actual mapped ports, HTTPS verification requirements, duplicate routes,
and existing review/apply authorization and drift protections.

Deployed image:
192.168.1.174:5000/anvilonix-dashboard:gateway-publish-20261017-r1@sha256:41096a52655be04cefbcecd637291af3af2a4f3c95e48c72c6806f0c972e7b98

Previous image for rollback:
192.168.1.174:5000/anvilonix-dashboard:gateway-health-20261016-r2@sha256:792bf4918084b472ac2ac451994ab8842e8ad543ef6c0d33ba8d1da374ca026c

Deployment validation: the replacement Dashboard pod became Ready. The deployed
publishing module matches the staged source. Live eligibility selected the
existing ready test deployment's actual mapped port; Gateway remained connected
at revision 18 with 12 saved routes, 11 enabled, and no draft changes. Browser
form/review verification passed after operator sign-in. The Publish action
selected the exact instance and actual mapped backend port, defaulted to public
HTTPS with HTTP redirect, and reached server-validated review successfully.
The review was cancelled without saving a draft or applying a route. Gateway
revision, draft routes and applied routes were read back and confirmed unchanged.
No existing service was newly published during validation.
