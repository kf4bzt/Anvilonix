#!/usr/bin/env bash
# Move anvilonix-backups' K3s state and archives onto docker-host and start
# the published image there. Run on docker-host, as root, with kubectl
# pointed at K3s (deploy/docker/k3s-migration-access.yaml grants enough):
#
#   systemctl stop homelab-gitops-poll.timer      # before pulling this change
#   git pull
#   deploy/docker/migrate-anvilonix-backups-from-k3s.sh [--pause-schedulers]
#
# docker-host ran an older copy of this app with older state, while K3s ran
# the newer code against the newer state (anvilonix-backups-state-recovered-
# 20261019). The two use the same ANVILONIX_SECRET, so K3s's encrypted
# credentials work here unchanged.
#
# Steps: copy K3s's archives into ./storage while the current app keeps
# running; stop it; keep ./data as data.pre-k3s-<timestamp> and .env as
# .env.pre-k3s-<timestamp>; copy K3s's state into ./data; add the workspace
# sign-in and host collector settings; start the published image; point
# the K3s Service (192.168.1.176) at docker-host. The poller timer is
# started again at the end.
#
# --pause-schedulers sets ANVILONIX_SCHEDULERS_PAUSED=true, as K3s had it:
# K3s's schedules are kept but don't run until it is removed. Without it,
# .env keeps its current setting.
#
# Rollback: docker compose down; mv data data.k3s; mv data.pre-k3s-<ts> data;
# cp .env.pre-k3s-<ts> .env; set IMAGE_TAG or use docker-compose.build.yml for
# the old code; docker compose up -d. The K3s volumes are only read.
set -euo pipefail

PAUSE=0
case "${1:-}" in
  '') ;;
  --pause-schedulers) PAUSE=1 ;;
  *) echo "usage: $0 [--pause-schedulers]" >&2; exit 1 ;;
esac

NS=anvilonix-backups
HELPER=anvilonix-backups-migrate
STATE_PVC=anvilonix-backups-state-recovered-20261019
STORAGE_PVC=anvilonix-backups-storage
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../anvilonix-backups" && pwd)"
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
systemctl is-active --quiet homelab-gitops-poll.timer \
  && { echo "Stop the poller first: systemctl stop homelab-gitops-poll.timer" >&2; exit 1; }
grep -q 'IMAGE_TAG:-' docker-compose.yml || { echo "docker-compose.yml still builds locally; git pull first" >&2; exit 1; }
[ "$(kubectl -n "$NS" get deploy anvilonix-backups -o jsonpath='{.spec.replicas}')" = 0 ] \
  || { echo "anvilonix-backups is not scaled to 0 on K3s" >&2; exit 1; }
[ -f .env ] || { echo "$APP_DIR/.env not found" >&2; exit 1; }
[ -d data ] || { echo "$APP_DIR/data not found" >&2; exit 1; }
mkdir -p storage

say "Turning off ArgoCD auto-sync (if it isn't already)"
kubectl -n argocd patch applications.argoproj.io anvilonix-backups --type merge \
  -p '{"spec":{"syncPolicy":{"automated":{"enabled":false}}}}' >/dev/null

say "Pulling the published image"
docker compose pull

DONE=0
cleanup() {
  kubectl -n "$NS" delete pod "$HELPER" --ignore-not-found --wait=false >/dev/null 2>&1 || true
  systemctl start homelab-gitops-poll.timer || true
  [ "$DONE" = 1 ] || echo "!! Migration did not finish; see the rollback steps at the top of $0" >&2
}
trap cleanup EXIT

# Both volumes are ReadWriteOnce and the K3s app is at 0, so a short-lived
# pod can mount them read-only. It uses the image K3s ran (already on the
# nodes), as the app's own user.
image=$(kubectl -n "$NS" get deploy anvilonix-backups -o jsonpath='{.spec.template.spec.containers[0].image}')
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
    command: ["sleep", "21600"]
    volumeMounts:
    - {name: state, mountPath: /state, readOnly: true}
    - {name: storage, mountPath: /storage, readOnly: true}
  volumes:
  - name: state
    persistentVolumeClaim: {claimName: $STATE_PVC, readOnly: true}
  - name: storage
    persistentVolumeClaim: {claimName: $STORAGE_PVC, readOnly: true}
EOF
kubectl -n "$NS" wait --for=condition=Ready "pod/$HELPER" --timeout=300s >/dev/null

# "<size> <path>" for every K3s archive. ./storage may already hold this
# host's own archives (names carry timestamps, so the two sets sit side by
# side); the check is that each K3s file is here at its full size.
k3s_files=$(kubectl -n "$NS" exec "$HELPER" -- find /storage -type f ! -path '/storage/lost+found/*' -printf '%s %P\n')
k3s_count=$(printf '%s\n' "$k3s_files" | grep -c .)
k3s_bytes=$(printf '%s\n' "$k3s_files" | awk '{b+=$1} END {printf "%.0f\n", b}')
missing() {  # prints the K3s archives not yet here at their full size
  printf '%s\n' "$k3s_files" | while read -r size path; do
    [ -n "$path" ] || continue
    [ "$(stat -c %s "storage/$path" 2>/dev/null)" = "$size" ] || echo "$path"
  done
}

if [ -z "$(missing)" ]; then
  say "All $k3s_count K3s archives are already in ./storage; not copying them again"
else
  need=$(( k3s_bytes / 1024 + 1048576 ))   # KiB, plus 1 GiB spare
  free=$(df -Pk storage/ | awk 'NR==2 {print $4}')
  [ "$free" -gt "$need" ] || { echo "storage has ${free} KiB free; need ${need}" >&2; exit 1; }
  say "Copying $k3s_count K3s archives ($k3s_bytes bytes) into ./storage; the current app keeps running"
  kubectl -n "$NS" exec "$HELPER" -- tar -C /storage --exclude=./lost+found -cf - . | tar -C storage/ -xf -
  left=$(missing)
  [ -z "$left" ] || { echo "these K3s archives did not copy completely:" >&2; echo "$left" >&2; exit 1; }
fi
echo "    all $k3s_count K3s archives present at full size"

say "Stopping the current anvilonix-backups"
docker compose down

say "Keeping the old state as data.pre-k3s-$STAMP and .env.pre-k3s-$STAMP"
mv data "data.pre-k3s-$STAMP"
cp -p .env ".env.pre-k3s-$STAMP"

say "Copying K3s state into ./data"
mkdir data
kubectl -n "$NS" exec "$HELPER" -- tar -C /state --exclude=./lost+found -cf - . | tar -C data -xf -
for f in backups.json sources.json users.json; do
  [ -s "data/$f" ] || { echo "copied state is missing $f" >&2; exit 1; }
done
# storage/ (trailing slash) so chown follows ./storage when it is a symlink.
chown -R "$APP_UID:$APP_UID" data storage/

say "Adding workspace sign-in and host collector settings to .env"
while IFS= read -r line; do set_env "$line"; done < <(
  for key in SSO_APP_ID SSO_SECRET SSO_DASHBOARD_URL SSO_PUBLIC_URL; do
    put "$key" "$(secret anvilonix-workspace-sso "$key")"
  done
  # The dashboard is a container on anvilonix-net here, not a cluster Service.
  put SSO_DASHBOARD_INTERNAL_URL http://anvilonix-dashboard:8083
  put ANVILONIX_HOST_COLLECTORS "$(secret anvilonix-host-collectors ANVILONIX_HOST_COLLECTORS)"
  [ "$PAUSE" = 1 ] && put ANVILONIX_SCHEDULERS_PAUSED true
)
chmod 600 .env

say "Starting the published image"
docker compose up -d
status=starting
for _ in $(seq 1 45); do
  status=$(docker inspect -f '{{.State.Health.Status}}' anvilonix-backups 2>/dev/null || echo starting)
  [ "$status" = healthy ] && break
  sleep 2
done
echo "    anvilonix-backups: $status ($(docker inspect -f '{{.Config.Image}}' anvilonix-backups))"
[ "$status" = healthy ] || { echo "not healthy; check: docker logs anvilonix-backups" >&2; exit 1; }

say "Pointing the K3s Service at docker-host"
if [ -n "$(kubectl -n "$NS" get svc anvilonix-backups -o jsonpath='{.spec.selector}')" ]; then
  kubectl -n "$NS" patch svc anvilonix-backups --type json -p '[{"op":"remove","path":"/spec/selector"}]' >/dev/null
fi
kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: discovery.k8s.io/v1
kind: EndpointSlice
metadata:
  name: anvilonix-backups-docker-host
  labels:
    kubernetes.io/service-name: anvilonix-backups
    endpointslice.kubernetes.io/managed-by: homelab-migration
  annotations:
    homelab/purpose: anvilonix-backups runs on docker-host ($DOCKER_HOST_IP:8081) since 2026-10-30; this keeps 192.168.1.176:8080 and in-cluster clients working
addressType: IPv4
endpoints:
- addresses: ["$DOCKER_HOST_IP"]
  conditions: {ready: true}
ports:
- {name: http, port: 8081, protocol: TCP}
EOF

DONE=1
echo
echo "Done. Check the app, run one manual backup and one test restore. Keep"
echo "data.pre-k3s-$STAMP until you're satisfied; it is the old docker-host state."
[ "$PAUSE" = 1 ] && echo "Schedulers are paused: remove ANVILONIX_SCHEDULERS_PAUSED from .env and run 'docker compose up -d' to resume them."
exit 0
