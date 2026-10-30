#!/usr/bin/env bash
# Export incus-control's state from K3s into a bundle for docker-host.
# Run wherever kubectl reaches the cluster:
#
#   deploy/docker/export-incus-control-from-k3s.sh ./incus-control-export
#
# It scales the K3s deployment to 0 (so nothing writes while the data is
# copied) and, on success, leaves it there: incus-control is down until the
# bundle is imported on docker-host (import-incus-control.sh). If anything
# fails after the scale-down, it scales K3s back up and removes the partial
# bundle. To roll back after a successful export:
#   kubectl -n incus-control scale deploy/incus-control --replicas=1
#
# kubectl exec must work: through a proxy that drops the Upgrade header (an
# NGINX Proxy Manager host without Websockets Support, for example) the copy
# fails with "Upgrade request required". Point KUBECONFIG at the K3s API
# directly in that case.
#
# The bundle holds secrets (session/backup secrets, the Incus client key):
# it is created mode 700 and should be deleted once imported.
set -euo pipefail

OUT="${1:?usage: $0 <output-dir>}"
NS=incus-control
HELPER=incus-control-export
umask 077

if [ -e "$OUT" ]; then echo "$OUT already exists" >&2; exit 1; fi

auto=$(kubectl -n argocd get applications.argoproj.io incus-control -o jsonpath='{.spec.syncPolicy.automated.enabled}')
if [ "$auto" != "false" ]; then
  echo "ArgoCD auto-sync for incus-control is not disabled; it would scale the app back up" >&2
  exit 1
fi

secret() { kubectl -n "$NS" get secret "$1" -o jsonpath="{.data.$2}" | base64 -d; }

DONE=0
cleanup() {
  kubectl -n "$NS" delete pod "$HELPER" --ignore-not-found --wait=false >/dev/null || true
  if [ "$DONE" != 1 ]; then
    echo "Export failed; scaling incus-control back up on K3s and removing $OUT" >&2
    kubectl -n "$NS" scale deploy/incus-control --replicas=1 >/dev/null || true
    rm -rf -- "${OUT:?}"
  fi
}
trap cleanup EXIT

mkdir -p "$OUT/data"

# Settings that live in K3s Secrets and must carry over. BACKUP_SECRET in
# particular decrypts secrets stored in ./data.
{
  echo "SESSION_SECRET=$(secret incus-control-session sessionSecret)"
  echo "BACKUP_SECRET=$(secret incus-control-backup backupSecret 2>/dev/null || true)"
  echo "MONITORING_TOKEN=$(secret incus-control-monitoringtoken monitoringToken)"
  echo "TRUST_PROXY=1"
} > "$OUT/k3s.env"

# K3s mounts the client credential at /app/tls; the compose file expects it
# under ./data/tls, so rewrite the config paths to match.
kubectl -n "$NS" get configmap incus-control-config -o jsonpath='{.data.config\.json}' \
  | sed 's#/app/tls/#/app/data/tls/#g' > "$OUT/config.production.json"

echo "Scaling incus-control to 0 on K3s..."
kubectl -n "$NS" scale deploy/incus-control --replicas=0
kubectl -n "$NS" wait --for=delete pod -l app=incus-control --timeout=120s

# The data volume is ReadWriteOnce, so read it through a short-lived pod
# using the image already on the nodes (it runs as the app's own user).
image=$(kubectl -n "$NS" get deploy incus-control -o jsonpath='{.spec.template.spec.containers[0].image}')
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
    persistentVolumeClaim: {claimName: incus-control-data, readOnly: true}
EOF
kubectl -n "$NS" wait --for=condition=Ready "pod/$HELPER" --timeout=180s >/dev/null

echo "Copying the data volume..."
kubectl -n "$NS" exec "$HELPER" -- tar -C /data --exclude=./lost+found -cf - . | tar -C "$OUT/data" -xf -
for f in users.json servers.json; do
  [ -s "$OUT/data/$f" ] || { echo "copied data is missing $f" >&2; exit 1; }
done

# The Secret-mounted credential is what the running app used (config.json
# pointed at /app/tls), so it wins over any older copy inside the volume.
mkdir -p "$OUT/data/tls"
secret incus-control-tls 'client\.crt' > "$OUT/data/tls/client.crt"
secret incus-control-tls 'client\.key' > "$OUT/data/tls/client.key"
DONE=1

echo
echo "Exported to $OUT:"
find "$OUT" -type f | sed "s#^$OUT/#  #" | sort
echo
echo "incus-control is now stopped on K3s. Next, on docker-host:"
echo "  copy $OUT there, then run deploy/docker/import-incus-control.sh <bundle-dir>"
