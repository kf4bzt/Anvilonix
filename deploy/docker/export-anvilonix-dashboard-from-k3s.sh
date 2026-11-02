#!/usr/bin/env bash
# Export anvilonix-dashboard's state from K3s into a bundle for docker-host,
# and point the K3s Service at docker-host. Run wherever kubectl reaches the
# cluster (a direct K3s kubeconfig; kubectl exec fails through the Rancher
# proxy):
#
#   deploy/docker/export-anvilonix-dashboard-from-k3s.sh ./anvilonix-dashboard-export
#
# It turns off ArgoCD auto-sync and scales the K3s deployment to 0 (so
# nothing writes /data while it is copied) and, on success, leaves it there:
# the dashboard is down until the bundle is imported on docker-host
# (import-anvilonix-dashboard.sh). The K3s Service then forwards to
# docker-host, so 192.168.1.180:8083, the dashboard.timsseclab.com ingress
# and in-cluster clients keep working. If anything fails, it scales K3s back
# up and removes the partial bundle. To roll back after a successful export:
#   kubectl -n anvilonix-dashboard delete endpointslice anvilonix-dashboard-docker-host
#   kubectl -n anvilonix-dashboard patch svc anvilonix-dashboard -p '{"spec":{"selector":{"app":"anvilonix-dashboard"}}}'
#   kubectl -n anvilonix-dashboard scale deploy/anvilonix-dashboard --replicas=1
#
# Not carried over: the Gateway settings (GATEWAY_*: the Caddy admin API is
# reachable only inside the cluster) and the Longhorn/state-backup status
# (it reads the Kubernetes API). Those panels show as unavailable on
# docker-host; gateway.json moves with the data.
#
# The bundle holds secrets (session and SSO secrets, app passwords): it is
# created mode 700 and should be deleted once imported.
set -euo pipefail

OUT="${1:?usage: $0 <output-dir>}"
NS=anvilonix-dashboard
HELPER=anvilonix-dashboard-export
DOCKER_HOST_IP="${DOCKER_HOST_IP:-192.168.1.223}"
umask 077

if [ -e "$OUT" ]; then echo "$OUT already exists" >&2; exit 1; fi
command -v kubectl >/dev/null || { echo "kubectl not found; run this where kubectl reaches K3s" >&2; exit 1; }

secret() { kubectl -n "$NS" get secret anvilonix-dashboard-config -o jsonpath="{.data.$1}" | base64 -d; }
put() {
  case "$2" in *"'"*) echo "$1 contains a single quote; set it by hand" >&2; exit 1 ;; esac
  printf "%s='%s'\n" "$1" "$2"
}

DONE=0
cleanup() {
  kubectl -n "$NS" delete pod "$HELPER" --ignore-not-found --wait=false >/dev/null || true
  if [ "$DONE" != 1 ]; then
    echo "Export failed; scaling anvilonix-dashboard back up on K3s and removing $OUT" >&2
    kubectl -n "$NS" scale deploy/anvilonix-dashboard --replicas=1 >/dev/null || true
    rm -rf -- "${OUT:?}"
  fi
}
trap cleanup EXIT

mkdir -p "$OUT/data"

# Single-quoted so Compose takes each value literally.
deploy_ip=$(kubectl -n anvilonix-deploy get svc anvilonix-deploy -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
[ -n "$deploy_ip" ] || { echo "no LoadBalancer address for anvilonix-deploy" >&2; exit 1; }
{
  for key in SESSION_SECRET COOKIE_SECURE TRUST_PROXY \
             CONTROL_PUBLIC_URL DEPLOY_PUBLIC_URL MONITORING_PUBLIC_URL BACKUPS_PUBLIC_URL \
             DEPLOY_USERNAME DEPLOY_PASSWORD MONITOR_USERNAME MONITOR_PASSWORD BACKUPS_STATUS_TOKEN \
             SSO_CONTROL_SECRET SSO_DEPLOY_SECRET SSO_MONITORING_SECRET SSO_BACKUPS_SECRET; do
    put "$key" "$(secret "$key")"
  done
  # K3s reaches the other apps by cluster DNS; on docker-host they are
  # containers on anvilonix-net, except anvilonix-deploy, still on K3s.
  put INCUS_CONTROL_URL http://incus-control:8080
  put BACKUPS_URL http://anvilonix-backups:8080
  put MONITORING_URL http://anvilonix-monitoring:8090
  put DEPLOY_URL "http://$deploy_ip:8082"
  put NODE_ENV production
} > "$OUT/k3s.env"
grep -q "^SESSION_SECRET='.\{32,\}'$" "$OUT/k3s.env" || { echo "SESSION_SECRET is missing or short" >&2; exit 1; }

echo "Turning off ArgoCD auto-sync..."
kubectl -n argocd patch applications.argoproj.io anvilonix-dashboard --type merge \
  -p '{"spec":{"syncPolicy":{"automated":{"enabled":false}}}}' >/dev/null

echo "Scaling anvilonix-dashboard to 0 on K3s..."
kubectl -n "$NS" scale deploy/anvilonix-dashboard --replicas=0
kubectl -n "$NS" wait --for=delete pod -l app=anvilonix-dashboard --timeout=120s

# The data volume is ReadWriteOnce, so read it through a short-lived pod
# using the image already on the nodes (it runs as the app's own user).
image=$(kubectl -n "$NS" get deploy anvilonix-dashboard -o jsonpath='{.spec.template.spec.containers[0].image}')
kubectl -n "$NS" delete pod "$HELPER" --ignore-not-found >/dev/null
kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata: {name: $HELPER}
spec:
  restartPolicy: Never
  securityContext: {runAsUser: 10001, runAsGroup: 10001}
  containers:
  - name: export
    image: $image
    command: ["sleep", "600"]
    volumeMounts: [{name: data, mountPath: /data, readOnly: true}]
  volumes:
  - name: data
    persistentVolumeClaim: {claimName: anvilonix-workspace-data, readOnly: true}
EOF
kubectl -n "$NS" wait --for=condition=Ready "pod/$HELPER" --timeout=180s >/dev/null

echo "Copying the data volume..."
kubectl -n "$NS" exec "$HELPER" -- tar -C /data --exclude=./lost+found -cf - . | tar -C "$OUT/data" -xf -
for f in deployments.json operations.json; do
  [ -s "$OUT/data/$f" ] || { echo "copied data is missing $f" >&2; exit 1; }
done

echo "Pointing the K3s Service at docker-host..."
kubectl -n "$NS" patch svc anvilonix-dashboard --type json -p '[{"op":"remove","path":"/spec/selector"}]' >/dev/null
kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: anvilonix-dashboard-docker-host
  labels:
    kubernetes.io/service-name: anvilonix-dashboard
    endpointslice.kubernetes.io/managed-by: homelab-migration
  annotations:
    homelab/purpose: anvilonix-dashboard moved to docker-host ($DOCKER_HOST_IP) on $(date +%F); this keeps 192.168.1.180:8083, the ingress and in-cluster clients working
addressType: IPv4
endpoints:
- addresses: ["$DOCKER_HOST_IP"]
  conditions: {ready: true}
ports:
- {name: http, port: 8083, protocol: TCP}
EOF
DONE=1

echo
echo "Exported to $OUT:"
find "$OUT" -type f | sed "s#^$OUT/#  #" | sort
echo
echo "anvilonix-dashboard is now stopped on K3s. Next, on docker-host:"
echo "  copy $OUT there, then run deploy/docker/import-anvilonix-dashboard.sh <bundle-dir>"
