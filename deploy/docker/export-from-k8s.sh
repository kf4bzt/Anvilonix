#!/usr/bin/env bash
# One-time data export: pulls anvilonix-backups' and incus-control's live
# state off their k8s PVCs (via `kubectl cp`) and their secrets/configmap
# (via `kubectl get -o jsonpath`) into this directory, laid out exactly how
# each app's own docker-compose.yml expects its bind mounts — so cutover is
# just "copy this directory to the Docker host and docker compose up".
#
# Read-only against the cluster: never restarts, scales, or deletes anything.
# Safe to re-run — it always overwrites its own output directories, and does
# not touch the k8s deployments, so the existing cluster keeps serving
# traffic throughout (see README.md's cutover section for when to actually
# stop the k8s Deployments).
#
# Usage: deploy/docker/export-from-k8s.sh [output-dir]
set -euo pipefail

OUT="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/export}"
echo "==> Exporting into $OUT"
mkdir -p "$OUT/anvilonix-backups/data" "$OUT/anvilonix-backups/storage" \
         "$OUT/incus-control/data" "$OUT/incus-control/data/tls"

ANV_POD=$(kubectl -n anvilonix-backups get pod -l app=anvilonix-backups -o jsonpath='{.items[0].metadata.name}')
ICP_POD=$(kubectl -n incus-control get pod -l app=incus-control -o jsonpath='{.items[0].metadata.name}')
echo "==> anvilonix-backups pod: $ANV_POD"
echo "==> incus-control pod:     $ICP_POD"

echo "==> Copying anvilonix-backups /app/data (users, sources, backup schedules/runs)"
kubectl -n anvilonix-backups cp "$ANV_POD:/app/data" "$OUT/anvilonix-backups/data" -c app

echo "==> Copying anvilonix-backups /app/storage (every backup .tar.gz — this is the"
echo "    slow part; it's currently ~13G, expect several minutes over the cluster network)"
kubectl -n anvilonix-backups cp "$ANV_POD:/app/storage" "$OUT/anvilonix-backups/storage" -c app

echo "==> Copying incus-control /app/data (servers, users, templates, alerts, etc.)"
kubectl -n incus-control cp "$ICP_POD:/app/data" "$OUT/incus-control/data" -c app

echo "==> Extracting incus-control's Incus trust cert (from the k8s Secret, not a PVC)"
kubectl -n incus-control get secret incus-control-tls -o jsonpath='{.data.client\.crt}' | base64 -d > "$OUT/incus-control/data/tls/client.crt"
kubectl -n incus-control get secret incus-control-tls -o jsonpath='{.data.client\.key}' | base64 -d > "$OUT/incus-control/data/tls/client.key"
chmod 600 "$OUT/incus-control/data/tls/client.key"

echo "==> Extracting incus-control's config.json (from its ConfigMap)"
kubectl -n incus-control get configmap incus-control-config -o jsonpath='{.data.config\.json}' > "$OUT/incus-control/config.production.json"

echo "==> Extracting secrets into .env files (reusing the EXACT existing values —"
echo "    regenerating ANVILONIX_SECRET would make every already-stored encrypted"
echo "    credential permanently undecryptable)"
{
  echo "SESSION_SECRET=$(kubectl -n anvilonix-backups get secret anvilonix-backups-session -o jsonpath='{.data.sessionSecret}' | base64 -d)"
  echo "ANVILONIX_SECRET=$(kubectl -n anvilonix-backups get secret anvilonix-backups-anvsecret -o jsonpath='{.data.anvilonixSecret}' | base64 -d)"
  echo "ANVILONIX_STATUS_TOKEN=$(kubectl -n anvilonix-backups get secret anvilonix-backups-statustoken -o jsonpath='{.data.statusToken}' | base64 -d)"
  echo "ANVILONIX_TRIGGER_TOKEN=$(kubectl -n anvilonix-backups get secret anvilonix-backups-triggertoken -o jsonpath='{.data.triggerToken}' | base64 -d)"
} > "$OUT/anvilonix-backups/.env"
chmod 600 "$OUT/anvilonix-backups/.env"

{
  echo "SESSION_SECRET=$(kubectl -n incus-control get secret incus-control-session -o jsonpath='{.data.sessionSecret}' | base64 -d)"
  echo "BACKUP_SECRET=$(kubectl -n incus-control get secret incus-control-backup -o jsonpath='{.data.backupSecret}' 2>/dev/null | base64 -d || true)"
  echo "ANVILONIX_STATUS_TOKEN=$(kubectl -n anvilonix-backups get secret anvilonix-backups-statustoken -o jsonpath='{.data.statusToken}' | base64 -d)"
  echo "ANVILONIX_TRIGGER_TOKEN=$(kubectl -n anvilonix-backups get secret anvilonix-backups-triggertoken -o jsonpath='{.data.triggerToken}' | base64 -d)"
  echo "# Set this to wherever the Docker host is actually reachable, e.g. http://192.168.1.50:8080"
  echo "ANVILONIX_PUBLIC_URL=http://CHANGE-ME:8080"
} > "$OUT/incus-control/.env"
chmod 600 "$OUT/incus-control/.env"

echo
echo "==> Done. Contents:"
du -sh "$OUT"/*/* 2>/dev/null
echo
echo "Next: review $OUT/incus-control/.env's ANVILONIX_PUBLIC_URL, copy both app"
echo "directories to the Docker host, and follow README.md's cutover steps."
