#!/usr/bin/env bash
# Export anvilonix-monitoring's settings from K3s into a bundle for docker-host.
# Run wherever kubectl reaches the cluster:
#
#   deploy/docker/export-anvilonix-monitoring-from-k3s.sh ./anvilonix-monitoring-export
#
# The app keeps no data, so this only reads Secrets; K3s keeps serving until
# switch-anvilonix-monitoring-to-docker-host.sh runs after the import.
#
# The bundle holds secrets (passwords, tokens, the SSO secret): it is created
# mode 700 and should be deleted once imported.
set -euo pipefail

OUT="${1:?usage: $0 <output-dir>}"
NS=anvilonix-monitoring
umask 077

if [ -e "$OUT" ]; then echo "$OUT already exists" >&2; exit 1; fi

secret() { kubectl -n "$NS" get secret "$1" -o jsonpath="{.data.$2}" | base64 -d; }

DONE=0
cleanup() { [ "$DONE" = 1 ] || rm -rf -- "${OUT:?}"; }
trap cleanup EXIT
mkdir -p "$OUT"

# Single-quoted so Compose takes each value literally (no $ interpolation,
# and the backslashes inside HOST_AGENTS_JSON survive).
put() {
  case "$2" in *"'"*) echo "$1 contains a single quote; set it by hand" >&2; exit 1 ;; esac
  printf "%s='%s'\n" "$1" "$2"
}

# The live pod reads the Secrets named below (some through envFrom, which is
# not in k8s/anvilonix-monitoring); HOST_AGENTS_JSON takes precedence over
# the ConfigMap's host-agents.json, so the ConfigMap is not carried over.
{
  put MONITORING_TOKEN "$(secret anvilonix-monitoring-monitoringtoken monitoringToken)"
  put MONITOR_USERNAME "$(secret anvilonix-monitoring-credentials username)"
  put MONITOR_PASSWORD "$(secret anvilonix-monitoring-credentials password)"
  put HOST_AGENTS_JSON "$(secret anvilonix-host-collectors HOST_AGENTS_JSON | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin), separators=(",", ":")))')"
  # The tokens HOST_AGENTS_JSON names in its tokenEnv fields.
  for key in $(kubectl -n "$NS" get secret anvilonix-host-collectors -o go-template='{{range $k, $v := .data}}{{$k}} {{end}}'); do
    [ "$key" = HOST_AGENTS_JSON ] || put "$key" "$(secret anvilonix-host-collectors "$key")"
  done
  for key in SSO_APP_ID SSO_SECRET SSO_DASHBOARD_URL SSO_PUBLIC_URL; do
    put "$key" "$(secret anvilonix-workspace-sso "$key")"
  done
  # K3s uses cluster DNS here, which docker-host can't resolve; use the
  # dashboard's LoadBalancer address until the dashboard moves too.
  dashboard_ip=$(kubectl -n anvilonix-dashboard get svc anvilonix-dashboard -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
  put SSO_DASHBOARD_INTERNAL_URL "http://$dashboard_ip:8083"
  put INCUS_CONTROL_URL "http://incus-control:8080"
  put POLL_SECONDS 15
  put NODE_ENV production
  # NGINX Proxy Manager is on another host.
  put PUBLISH_ADDRESS 0.0.0.0
} > "$OUT/k3s.env"

grep -q "^SSO_SECRET='.\{32,\}'$" "$OUT/k3s.env" || { echo "SSO_SECRET is missing or short" >&2; exit 1; }
DONE=1

echo "Exported to $OUT/k3s.env ($(grep -c . "$OUT/k3s.env") settings):"
cut -d= -f1 "$OUT/k3s.env" | sed 's/^/  /'
echo
echo "Next, on docker-host: copy $OUT there, then run"
echo "  deploy/docker/import-anvilonix-monitoring.sh <bundle-dir>"
