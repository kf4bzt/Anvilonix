#!/usr/bin/env bash
# Remove the K3s forwarding left by the docker-host migration: for each moved
# app, the selector-less Service (with its old LoadBalancer address) and the
# `<app>-docker-host` EndpointSlice that sends it to docker-host, plus the
# anvilonix-dashboard ingress. Run from a workstation with an admin
# kubeconfig (docker-host's migration access cannot delete Services):
#
#   KUBECONFIG=~/.kube/k3s-direct.yaml deploy/docker/remove-k3s-forwarding.sh
#
# The scaled-to-zero Deployments, their volumes and the ArgoCD Applications
# stay until K3s is retired. Each object is saved first; rollback:
#
#   kubectl apply -f <backup dir>
set -euo pipefail

# namespace service old-address:port public-hostname
APPS=(
  "homepage-bookmarks homepage-bookmarks 192.168.1.175:3000 -"
  "anvilonix-backups anvilonix-backups 192.168.1.176:8080 incus-backups.timsseclab.com"
  "incus-control incus-control 192.168.1.177:8080 incus-lab.timsseclab.com"
  "anvilonix-monitoring anvilonix-monitoring 192.168.1.178:8090 monitor.timsseclab.com"
  "anvilonix-deploy anvilonix-deploy 192.168.1.179:8082 deploy.timsseclab.com"
  "anvilonix-dashboard anvilonix-dashboard 192.168.1.180:8083 dashboard.timsseclab.com"
)
BACKUP="${BACKUP_DIR:-$HOME/k3s-forwarding-backup-$(date +%Y%m%d-%H%M%S)}"

say() { echo "==> $*"; }
saved() {  # saved KIND NS NAME: print the object without server-set fields
  kubectl -n "$2" get "$1" "$3" -o yaml | python3 -c '
import sys, yaml
o = yaml.safe_load(sys.stdin)
m = o["metadata"]
for k in ("uid", "resourceVersion", "creationTimestamp", "generation", "managedFields"):
    m.pop(k, None)
m.get("annotations", {}).pop("kubectl.kubernetes.io/last-applied-configuration", None)
o.pop("status", None)
o.get("spec", {}).pop("clusterIP", None)
o.get("spec", {}).pop("clusterIPs", None)
yaml.safe_dump(o, sys.stdout, sort_keys=False)'
}
code() { curl -sS -m 8 -o /dev/null -w '%{http_code}' "$@" 2>/dev/null || true; }

# --- Preflight: nothing changes until all of these pass. ---
command -v kubectl >/dev/null || { echo "kubectl not found" >&2; exit 1; }
python3 -c 'import yaml' 2>/dev/null || { echo "python3 with PyYAML is needed" >&2; exit 1; }
kubectl auth can-i delete services -n incus-control >/dev/null || { echo "this kubeconfig cannot delete Services; use an admin one" >&2; exit 1; }
for app in "${APPS[@]}"; do
  read -r ns svc _ _ <<<"$app"
  sel=$(kubectl -n "$ns" get svc "$svc" -o jsonpath='{.spec.selector}')
  [ -z "$sel" ] || { echo "$ns/$svc has a selector ($sel); it is not forwarding, leaving everything alone" >&2; exit 1; }
  kubectl -n "$ns" get endpointslice "$svc-docker-host" >/dev/null
done
backend=$(kubectl -n anvilonix-dashboard get ingress anvilonix-dashboard -o jsonpath='{.spec.rules[*].http.paths[*].backend.service.name}')
[ "$backend" = anvilonix-dashboard ] || { echo "unexpected backend for the anvilonix-dashboard ingress: $backend" >&2; exit 1; }

say "Saving the objects to $BACKUP"
mkdir -p "$BACKUP"; chmod 700 "$BACKUP"
for app in "${APPS[@]}"; do
  read -r ns svc _ _ <<<"$app"
  { saved service "$ns" "$svc"; echo ---; saved endpointslice "$ns" "$svc-docker-host"; } > "$BACKUP/$ns.yaml"
done
saved ingress anvilonix-dashboard anvilonix-dashboard > "$BACKUP/anvilonix-dashboard-ingress.yaml"

say "Deleting"
kubectl -n anvilonix-dashboard delete ingress anvilonix-dashboard
for app in "${APPS[@]}"; do
  read -r ns svc _ _ <<<"$app"
  kubectl -n "$ns" delete endpointslice "$svc-docker-host"
  kubectl -n "$ns" delete service "$svc"
done

say "Checking"
fail=0
for app in "${APPS[@]}"; do
  read -r ns svc old host <<<"$app"
  gone=$(code "http://$old/")
  if [ "$host" = - ]; then pub=-; else pub=$(code "https://$host/"); fi
  printf '  %-22s old %-20s %s   public %-30s %s\n' "$ns" "$old" "${gone:-none}" "$host" "$pub"
  [ "$gone" = 000 ] || [ -z "$gone" ] || fail=1
  [ "$pub" = - ] || [[ "$pub" =~ ^(200|30[0-9]|401)$ ]] || fail=1
done
echo
if [ "$fail" = 0 ]; then
  echo "Done. Old addresses no longer answer; public hostnames still do (through NPM)."
else
  echo "Something answered unexpectedly (an old address still up, or a hostname failing)." >&2
  echo "Rollback: kubectl apply -f $BACKUP" >&2
  exit 1
fi
echo "Backup kept in $BACKUP."
