#!/usr/bin/env bash
# Move anvilonix-deploy from K3s to docker-host. Run on docker-host, as root,
# with kubectl pointed at K3s (deploy/docker/k3s-migration-access.yaml
# grants enough):
#
#   deploy/docker/migrate-anvilonix-deploy-from-k3s.sh
#
# It turns off ArgoCD auto-sync, writes .env from the K3s Secrets (with
# docker-host addresses for Incus Control and the dashboard), scales the K3s
# deployment to 0, copies its data volume into ./data, starts the published
# image and points the K3s Service (192.168.1.179) at docker-host. The app is
# down from the scale-down until it is healthy here, normally under a minute.
# If anything fails before it starts here, K3s is scaled back up.
#
# K3s has run 0.1.0 since 2026-10-26, when ArgoCD replaced the hand-deployed
# 0.5.0 (hardening-20261022-r1) with the manifest's tag; this starts 0.5.0,
# which reads the same data files.
#
# Rollback: docker compose down; then
#   kubectl -n anvilonix-deploy delete endpointslice anvilonix-deploy-docker-host
#   kubectl -n anvilonix-deploy patch svc anvilonix-deploy -p '{"spec":{"selector":{"app":"anvilonix-deploy"}}}'
#   kubectl -n anvilonix-deploy scale deploy/anvilonix-deploy --replicas=1
# The K3s volume is only read.
set -euo pipefail

NS=anvilonix-deploy
HELPER=anvilonix-deploy-migrate
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../anvilonix-deploy" && pwd)"
DOCKER_HOST_IP="${DOCKER_HOST_IP:-192.168.1.223}"
STAMP=$(date +%Y%m%d-%H%M%S)
APP_UID=10001
umask 077

say() { echo "==> $*"; }
secret() { kubectl -n "$NS" get secret "$1" -o jsonpath="{.data.$2}" | base64 -d; }
put() {
  case "$2" in *"'"*) echo "$1 contains a single quote; set it by hand" >&2; exit 1 ;; esac
  printf "%s='%s'\n" "$1" "$2"
}
set_env() {  # set_env KEY=VALUE-line: replace the key in .env, or append it
  local line="$1" key=${1%%=*} tmp
  if grep -q "^$key=" .env; then
    tmp=$(mktemp)
    K="$key" L="$line" awk -F= '$1 == ENVIRON["K"] {print ENVIRON["L"]; next} {print}' .env > "$tmp"
    cat "$tmp" > .env; rm -f "$tmp"
  else
    printf '%s\n' "$line" >> .env
  fi
}

cd "$APP_DIR"

# --- Preflight: nothing changes until all of these pass. ---
command -v kubectl >/dev/null || { echo "kubectl not found" >&2; exit 1; }
docker network inspect anvilonix-net >/dev/null
[ -z "$(docker compose ps -a -q 2>/dev/null)" ] || { echo "anvilonix-deploy already has a container here" >&2; exit 1; }
kubectl -n "$NS" get deploy anvilonix-deploy >/dev/null
say "Pulling the published image"
docker compose pull

say "Writing .env from the K3s Secrets"
if [ -f .env ]; then cp -p .env ".env.pre-k3s-$STAMP"; else cp .env.example .env; fi
while IFS= read -r line; do set_env "$line"; done < <(
  for key in SESSION_SECRET INCUS_CONTROL_USERNAME INCUS_CONTROL_PASSWORD COOKIE_SECURE TRUST_PROXY; do
    put "$key" "$(secret anvilonix-deploy-config "$key")"
  done
  for key in SSO_APP_ID SSO_SECRET SSO_DASHBOARD_URL SSO_PUBLIC_URL; do
    put "$key" "$(secret anvilonix-workspace-sso "$key")"
  done
  # Containers on anvilonix-net here, not cluster Services or public names.
  put INCUS_CONTROL_URL http://incus-control:8080
  put SSO_DASHBOARD_INTERNAL_URL http://anvilonix-dashboard:8083
  # NGINX Proxy Manager, as on K3s.
  put TRUSTED_PROXY_CIDRS 192.168.1.17/32
)
chmod 600 .env
grep -q "^SESSION_SECRET='.\{32,\}'$" .env || { echo "SESSION_SECRET is missing or short" >&2; exit 1; }

say "Turning off ArgoCD auto-sync"
kubectl -n argocd patch applications.argoproj.io anvilonix-deploy --type merge \
  -p '{"spec":{"syncPolicy":{"automated":{"enabled":false}}}}' >/dev/null

STARTED=0
cleanup() {
  kubectl -n "$NS" delete pod "$HELPER" --ignore-not-found --wait=false >/dev/null 2>&1 || true
  if [ "$STARTED" != 1 ]; then
    echo "!! Migration failed before anvilonix-deploy started here; scaling K3s back up" >&2
    kubectl -n "$NS" scale deploy/anvilonix-deploy --replicas=1 >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

say "Scaling anvilonix-deploy to 0 on K3s"
kubectl -n "$NS" scale deploy/anvilonix-deploy --replicas=0 >/dev/null
kubectl -n "$NS" wait --for=delete pod -l app=anvilonix-deploy --timeout=120s >/dev/null || true

# The data volume is ReadWriteOnce, so read it through a short-lived pod
# using the image already on the nodes (it runs as the app's own user).
image=$(kubectl -n "$NS" get deploy anvilonix-deploy -o jsonpath='{.spec.template.spec.containers[0].image}')
kubectl -n "$NS" delete pod "$HELPER" --ignore-not-found >/dev/null
kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata: {name: $HELPER}
spec:
  restartPolicy: Never
  securityContext: {runAsUser: $APP_UID, runAsGroup: $APP_UID}
  containers:
  - name: migrate
    image: $image
    command: ["sleep", "600"]
    volumeMounts: [{name: data, mountPath: /data, readOnly: true}]
  volumes:
  - name: data
    persistentVolumeClaim: {claimName: anvilonix-deploy-data, readOnly: true}
EOF
kubectl -n "$NS" wait --for=condition=Ready "pod/$HELPER" --timeout=180s >/dev/null

say "Copying the data volume into ./data"
if [ -e data ]; then mv data "data.pre-k3s-$STAMP"; echo "    kept the old ./data as data.pre-k3s-$STAMP"; fi
mkdir data
kubectl -n "$NS" exec "$HELPER" -- tar -C /data --exclude=./lost+found -cf - . | tar -C data -xf -
for f in users.json deployments.json; do
  [ -s "data/$f" ] || { echo "copied data is missing $f" >&2; exit 1; }
done
chown -R "$APP_UID:$APP_UID" data
chmod 700 data

say "Starting the published image"
docker compose up -d
STARTED=1
status=starting
for _ in $(seq 1 30); do
  status=$(docker inspect -f '{{.State.Health.Status}}' anvilonix-deploy 2>/dev/null || echo starting)
  [ "$status" = healthy ] && break
  sleep 2
done
echo "    anvilonix-deploy: $status ($(docker inspect -f '{{.Config.Image}}' anvilonix-deploy))"
[ "$status" = healthy ] || { echo "not healthy; check: docker logs anvilonix-deploy (rollback steps are at the top of $0)" >&2; exit 1; }

say "Pointing the K3s Service at docker-host"
kubectl -n "$NS" patch svc anvilonix-deploy --type json -p '[{"op":"remove","path":"/spec/selector"}]' >/dev/null
kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: anvilonix-deploy-docker-host
  labels:
    kubernetes.io/service-name: anvilonix-deploy
    endpointslice.kubernetes.io/managed-by: homelab-migration
  annotations:
    homelab/purpose: anvilonix-deploy moved to docker-host ($DOCKER_HOST_IP:8085) on $(date +%F); this keeps 192.168.1.179:8082 and in-cluster clients working
addressType: IPv4
endpoints:
- addresses: ["$DOCKER_HOST_IP"]
  conditions: {ready: true}
ports:
- {name: http, port: 8085, protocol: TCP}
EOF

echo
echo "Done. anvilonix-deploy runs here on port 8085. Next: point the dashboard's"
echo "DEPLOY_URL at http://anvilonix-deploy:8082 and NPM's deploy host at $DOCKER_HOST_IP:8085."
