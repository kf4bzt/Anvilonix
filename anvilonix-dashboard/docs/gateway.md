# Anvilonix Gateway — LAN pilot

Gateway is a native Dashboard module backed by a separate Caddy 2.11.7 service.
Open Workspace > Gateway. Add/edit a hostname, optional instance context, stable
private IPv4 backend, HTTP service port, client protocol and enabled state. Review
and save the draft, then separately review and apply the complete route set.
Disabling/removing a route affects traffic only after apply. Removal is reversible
through configuration history. Restore draft restores settings, not traffic;
review and apply the restored draft separately.

Current LAN endpoint: **192.168.1.223** (`docker-host`), TCP 80 and 443, since
2026-11-02. The gateway runs from [`anvilonix-gateway/`](../../anvilonix-gateway)
(Docker Compose); its routes point at docker-host addresses and each app's
published port. NGINX Proxy Manager remains the front door: no public DNS
record or UniFi forward points at the gateway. To test a route, override the
hostname for one request, for example
`curl --resolve <host>:443:192.168.1.223 https://<host>/`.

The sections below are the pilot's history on K3s (2026-10-15 to 10-16), where
the LAN endpoint was `192.168.1.181`; that deployment is scaled to 0.

## Installation and isolation

Current installation: see [`anvilonix-gateway/README.md`](../../anvilonix-gateway/README.md).
The rest of this section describes the K3s pilot.

Kubernetes resources: k8s/anvilonix-gateway/resources.yaml (removed 2026-11-06; see git history). The Caddy image is pinned
by digest; its unnecessary privileged-port file capability is removed so it runs
as UID 10001, with all Linux capabilities dropped and a read-only root filesystem.
It has no Kubernetes API token. A 2Gi Longhorn PVC stores Caddy autosave configuration
and certificate/CA data. Startup resumes the autosave file when present; bootstrap
is used only for a new installation.

The original gateway and gateway-admin Services remain ClusterIP. A separate
`gateway-lan` LoadBalancer pins 192.168.1.181, maps 80 -> 8080 and 443 -> 8443, allocates
no NodePorts, and restricts external clients to 192.168.1.0/24. Cilium kernel frontend
maps were checked for that restriction. Its VXLAN/cross-node LB path uses SNAT with
reserved:world identity at the destination pod. The user explicitly approved a
CiliumNetworkPolicy allowing world only to Gateway pod ports 8080/8443. That exception
is broader at the pod level: directly reachable pod web ports also accept that
identity. Administration 2019 is excluded and remains Dashboard-pod-only. Both direct
LAN admin access and access from the Deploy pod were tested unavailable. Cluster-wide
Cilium routing/L2 settings and other services were not changed.

Dashboard configuration (server-side environment):

- GATEWAY_ADMIN_URL=http://anvilonix-gateway:2019
- GATEWAY_HTTP_URL=http://anvilonix-gateway:8080
- GATEWAY_HTTPS_URL=https://anvilonix-gateway:8443
- GATEWAY_LAN_ADDRESS=192.168.1.223
- GATEWAY_DNS_ZONE=timsseclab.com
- GATEWAY_BACKEND_TRUST_FILE=/etc/anvilonix-backend-trust/profiles.json
- GATEWAY_ACCESS_FILE=/etc/anvilonix-access/profiles.json
- GATEWAY_CA_FILE=/etc/anvilonix-gateway-ca/root.crt

These are the docker-host values; the dashboard reaches the gateway by container
name on `anvilonix-net` and mounts the gateway's `config/` directory (see the
dashboard's `.env.example`). On K3s they were the `*.svc.cluster.local` names
and `192.168.1.181`.

For another installation, change the service addresses and bootstrap allowed
origin together. The engine must be dedicated to Anvilonix; it is not an adapter
for arbitrary existing Caddy configuration. No credentials or arbitrary engine
URLs are accepted from browser requests.

## HTTPS and connectivity

Client protocols: HTTP, private HTTPS using Caddy's internal CA, or public HTTPS
using Caddy's automatic certificate management. Backend transport is HTTP only in
this release. Only exact DNS hostnames are supported; wildcard names, paths and
arbitrary Caddy snippets are rejected. Backends are RFC1918 IPv4 literals; loopback,
link-local metadata, public IPs and administration port 2019 are rejected. Use fixed
addresses/reservations. Instance links verify UUID during the draft review but do
not follow future IP changes or grant a readiness guarantee.

Check sends GET / through the configured private gateway listener, with the saved
route's Host and SNI. It takes no caller-controlled path/URL/headers, follows no
redirects and forwards no credentials/cookies. The route must be enabled and match
the applied record. HTTP status is reported separately from application readiness.
HTTPS checks enforce certificate verification and report expiry for verified
certificates. The mounted public Gateway CA is trusted only for private/internal HTTPS checks.
Public HTTPS uses system public CA trust; verification is never bypassed. The public
CA is exported from the authenticated Gateway pod into gateway-check-ca ConfigMap
before installing the Dashboard CA mount. No private key is exported. Recreate that
ConfigMap before restoring the Dashboard deployment into a new cluster. Check results are short-lived browser observations,
not a continuous monitor or proof of public DNS routing. HTTP-to-HTTPS redirects
are disabled for this pilot; use the selected scheme explicitly.

Public HTTPS needs intentional DNS and WAN/challenge routing to the gateway. Before
WAN cutover, obtain public certificates, validate certificate/CA backups, explicitly
change the LAN-only source restriction, then forward UniFi TCP 80/443 to
192.168.1.181 ports 80/443. Review the ingress policy, verify backend connectivity, certificates, secure cookies, sign-in, redirects
and streaming/WebSockets, then migrate one route with a tested NPM rollback.
Dashboard sign-in does not automatically protect published applications. Per-route
SSO/access policies and DNS-provider credentials are not part of this first release.

## Persistence and recovery

Dashboard writes gateway.json under DATA_DIR. It contains draft/applied routes,
revision history and apply history, and is included when the existing Dashboard
state directory is backed up. Caddy's separate PVC contains keys and certificates;
it persists restarts but is not yet enrolled in a dedicated offsite backup cycle.
Certificate/CA backup and restore validation is required before public production
cutover. Do not treat a persistent volume as a backup.

The store uses serialized atomic replacement in the existing single-replica
Dashboard deployment. Reviews last five minutes and bind to the exact authenticated
session, route version and (for engine apply) Caddy ETag/current configuration.
Administrator identity is rechecked at apply. Caddy changes are conditional and
read back before success is recorded. External engine changes are refused.
A pending apply is saved before submission. Interrupted work is marked needs-attention
on restart and is not replayed. Inspect engine state can reconcile Dashboard records
only when Caddy exactly matches the current draft or last applied route set. It does
not modify traffic or adopt unknown external configuration. History limits stop
new saves rather than silently discarding revisions. No automatic retention pruning.

## Validation

150 Dashboard tests passed, including 15 Gateway tests covering administrator and
same-origin authorization, validation, review expiry/session binding, replacement
instance UUIDs, stale route versions, external engine changes, rejected/lost applies,
restart recovery, draft restoration, scoped checks and reconciliation.
Browser validation exercised add -> review -> save draft -> review apply -> apply ->
Check against a localhost-only Caddy engine, returning HTTP 200 from Deploy.
Live Kubernetes verification and image digests are in /tmp/anvilonix-gateway.

Final Dashboard image: 192.168.1.174:5000/anvilonix-dashboard:gateway-20261015-r2@sha256:ac717a1f24b9e7e8e03ef5117883348d9857e6fec28fd2983be22fde2590b3f9

Live validation completed: the private Deploy route returned HTTP 200; the existing
public Deploy route also returned HTTP 200 without DNS/NPM changes. Gateway resumed
its saved route after an engine restart. During a Dashboard restart, 35 correctly
addressed requests through the separate Gateway all returned HTTP 200. Dashboard
administration access succeeded; a Deploy-pod request resolved the admin DNS name
but timed out under the ingress policy. Both Gateway Services remain ClusterIP.
All 16 Incus instance configurations were unchanged and all five existing Argo
Applications were Synced/Healthy. Gateway/ Dashboard image readiness was verified.

LAN phase validation: 153 Dashboard tests passed, plus 15 targeted Deploy proxy,
cookie/configuration/API regressions. LAN HTTP and CA-verified HTTPS returned 200.
Shared sign-in through the LAN Gateway authenticated the expected Deploy admin and
issued a Secure session cookie; test sessions were logged out. A targeted Deploy
fix now recognizes the explicit NPM/K3S proxy allowlist, automatically secures HTTPS
session cookies and preserves HTTP lab access. Accounts, roles and signing keys are
unchanged. Public Deploy remained 200, all 16 Incus instances were unchanged, and
existing Argo applications stayed healthy. See local phase evidence artifacts.

## Cloudflare DNS preparation — 2026-10-15

Gateway now has a pinned Cloudflare DNS module and a dedicated namespace Secret
`gateway-cloudflare-dns`. Only the Caddy engine receives its token; Dashboard never
reads it. Set GATEWAY_DNS_ZONE on Dashboard to scope DNS-backed public routes to the
managed zone. Existing private and HTTP compilation is unchanged; public routes
use the runtime placeholder `{env.CLOUDFLARE_API_TOKEN}`. No token is stored in
route history or the Caddyfile generated by Dashboard. Create the Secret separately
before applying the engine manifest; secret contents do not belong in Git.

156 Dashboard tests passed. An isolated, non-root staging ACME Job successfully
issued a certificate for the pilot hostname, checked hostname/private-key matching
and staging issuer, and verified DNS challenge cleanup. The test required DNS
egress to the zone's authoritative Cloudflare nameservers in addition to cluster
DNS and public HTTPS. Its temporary policy does not apply to the live engine.
The live engine retains its existing egress behavior. No public route, production
certificate, DNS address record, NPM host or UniFi forwarding changed in this phase.

Local Gateway recovery snapshot remains validated. Export of its CA/TLS private
keys to Garage and isolated restore still await the explicit pending approval.
The existing four-app recurring backup policy does not include Gateway. Public
certificate issuance/renewal and WAN cutover require further validation; staging
success does not prove production certificate trust or scheduled renewal.

## Approved Gateway backup and restore — 2026-10-15

The pending key-export approval was granted explicitly. The validated manual
checkpoint exported to the existing default Garage target with Completed/100%
status and no errors. A separate healthy restored volume matched all 13 source
file fingerprints and passed saved-config, CA-chain and certificate/private-key
checks for two service certificates. The helper ran read-only, without API token
or application server, under deny-all networking. Owned test resources were
removed after validation; the manual production snapshot and backup are retained.
No recurring Gateway backup or retention changes were made.

This supersedes the earlier pending-approval note. It verifies offline volume
recovery, not cold Caddy startup or whole-cluster recovery. The Cloudflare Secret
and manifests are outside this PVC checkpoint; Dashboard route history is
separately protected. See anvilonix-deploy/docs/gateway-state-recovery.md. Public
issuance/renewal, remaining NPM route migration and WAN cutover are still pending.

## Public certificate pilot — 2026-10-15

Deploy now uses public HTTPS through the Cloudflare DNS-01 adapter. A fresh LAN
connection with system public trust returned HTTP200; shared sign-in and Secure
session cookies passed. No public DNS address, NPM host or UniFi forwarding changed.
ACME TXT cleanup was verified. The fresh manual Garage backup containing the public
certificate/key completed at 100%; its isolated read-only restore matched all 18
files and the exact certificate fingerprint served by Gateway. Three saved service
certificate/key pairs and the CA chain validated. The older private checkpoint
remains retained. Actual production renewal has not been observed or forced.

A full NPM UI audit found ten forced-HTTPS routes, exploit filtering on Dashboard
and Backups, and Dashboard WebSockets. No custom locations/config, HSTS or cache
rules were present. Redirect and exploit-filter parity, verified Argo HTTPS
upstream support, MinIO/Longhorn backend review and broader route tests remain
cutover gates. See anvilonix-deploy/docs/gateway-public-tls.md for scope and evidence.

## HTTPS upstream pilot and explicit redirects — 2026-10-15

Routes now support verified HTTPS upstreams with an exact TLS hostname and system
trust or an operator-installed, endpoint-bound self-signed certificate profile.
No insecure verification mode is exposed. Argo CD's profile was authenticated
against its Kubernetes public certificate; Gateway returned HTTP 200 with TLS
verification on both client and upstream legs. Public traffic remains on NPM.
Deploy and Argo routes now have explicit canonical HTTP-to-HTTPS 308 redirects.
All 162 Dashboard tests passed. Immutable public-certificate ConfigMaps must be
provisioned in both namespaces before applying the saved deployment manifests;
these are recovery dependencies outside the Gateway state PVC. Backend certificate
rotation requires a verified replacement profile and updates to both mounts.
See anvilonix-deploy/docs/gateway-backend-tls.md for the operational procedure.

## Request policy and console migration check — 2026-10-15

Added the fixed `npm-basic-v1` query/User-Agent policy with route review and UI
selection. Existing routes retain their previous shape when the policy is absent.
Dashboard and Backups now have parallel filtered, public-HTTPS Gateway pilots;
NPM, public DNS addresses and UniFi forwarding are unchanged. All 165 regression
tests passed, 33 isolated GET probes matched observed NPM behavior, and 20 live
HTTP/HTTPS checks passed. The live Dashboard terminal WebSocket returned output
and ping/pong and rejected wrong origins, cookies and ticket replay. No guest
commands were sent or console contents recorded. This basic policy is not a WAF.
See anvilonix-deploy/docs/gateway-request-policy.md for limits and remaining gates.

## Expanded pilot routes — 2026-10-15

Added parallel Hubble, GitLab, Control, Monitoring, Rancher and Garage web UI routes.
GitLab uses a new fixed HTTPS-only scheme header compatibility option, verified
through its HTTPS redirect and sign-in page. All 167 Dashboard tests passed.
MinIO was confirmed retired and excluded. Longhorn's old NPM target returns 502;
its public redirect is Cloudflare Access, while the current K3S frontend/API work
internally. Longhorn is held pending Access origin verification and backend
identity confirmation. No NPM, public DNS address or UniFi settings changed.
Basic route checks are not complete authenticated application workflow validation.
See anvilonix-deploy/docs/gateway-route-validation.md for remaining gates.

## Protected Longhorn pilot — 2026-10-15

The current K3S Longhorn frontend now has a parallel Gateway route with mandatory
Cloudflare Access origin verification. The operator supplied the AUD identifier;
immutable profile ConfigMaps bind hostname, backend, issuer and audience. A
loopback-only verifier sidecar uses pinned jose, with no DNS token, key/PVC or
service-account access. Six verifier tests passed on host and production runtime,
and an isolated Caddy fixture verified admission/denial and failure closure.
All 171 Dashboard tests passed. Live missing/forged/spoofed requests are denied;
the real Cloudflare token success check passed via the private human sign-in
helper on 2026-10-16. The verifier health probe was adjusted for its CPU cap and is stable.
These ConfigMaps and the verifier image are additional recovery dependencies
outside the certificate PVC. A post-Access Garage checkpoint and isolated
offline restore succeeded. NPM, public DNS addresses and UniFi remain unchanged.
See anvilonix-deploy/docs/gateway-cloudflare-access.md for limits and handoff.

## TCP protocol policy and workflow validation — 2026-10-16

New state and bootstrap Caddy configurations explicitly enable HTTP/1.1 and
HTTP/2 only. Legacy saved state remains recognized until a reviewed, guarded
apply disables HTTP/3; interrupted policy applies can be reconciled only against
the exact recorded configuration. Route history cannot silently revert the
protocol policy. The live migration preserved all 12 routes with no drift.
All 175 Dashboard tests, isolated Caddy TLS protocol checks and 22 live route
checks passed with no Alt-Svc advertisement. Shared sign-in/logout passed for
all four Anvilonix apps; console WebSocket admission/output/ping-pong and negative
checks passed; Longhorn accepted a real operator Cloudflare Access token.

The Gateway Garage checkpoint's isolated read-only restore matched all 45 file
hashes and 12 certificate/key pairs. Its offline validator now distinguishes
unused expired pilot certificates from active saved issuer policies while
preserving every key and checking signatures. All ten active public certificates
remain valid; 15 offline regression tests passed. See the Deploy repository's
`docs/gateway-http-protocols.md` for the paired Dashboard checkpoint and remaining
application/WAN gates. NPM, public DNS addresses and UniFi remain unchanged.
