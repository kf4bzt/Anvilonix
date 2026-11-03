#!/usr/bin/env bash
# Rebuild and redeploy anvilonix-backups onto its Incus container.
#
# Run from your workstation (needs `incus` on your PATH and access to the
# target container). Packages the current working tree, pushes it into the
# container, replaces /opt/anvilonix-backups (app code only — config and data
# live under /etc/anvilonix-backups and /var/lib/anvilonix-backups and are
# untouched), reinstalls dependencies, and restarts the systemd service.
#
# Usage: deploy/incus-redeploy.sh [container-name]
set -euo pipefail

CONTAINER="${1:-anvilonix-backups}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARBALL="$(mktemp -t anvilonix-backups-XXXXXX.tar.gz)"
REMOTE_TARBALL="/tmp/$(basename "$TARBALL")"

cleanup() {
  rm -f "$TARBALL"
  incus exec "$CONTAINER" -- rm -f "$REMOTE_TARBALL" 2>/dev/null || true
}
trap cleanup EXIT

echo "==> Packaging working tree from $REPO_ROOT"
tar -C "$REPO_ROOT" \
  --exclude=node_modules --exclude=.git --exclude=deploy \
  -czf "$TARBALL" .

echo "==> Pushing to $CONTAINER:$REMOTE_TARBALL"
incus file push "$TARBALL" "$CONTAINER$REMOTE_TARBALL"

echo "==> Stopping service"
incus exec "$CONTAINER" -- systemctl stop anvilonix-backups

echo "==> Replacing /opt/anvilonix-backups"
incus exec "$CONTAINER" -- bash -c "
  set -euo pipefail
  rm -rf /opt/anvilonix-backups
  mkdir -p /opt/anvilonix-backups
  tar -xzf '$REMOTE_TARBALL' -C /opt/anvilonix-backups
"

echo "==> Installing dependencies"
incus exec "$CONTAINER" -- bash -c "
  set -euo pipefail
  cd /opt/anvilonix-backups
  npm ci --omit=dev
  # Code is root-owned and read-only to the service (README, Install on bare metal).
  chown -R root:root /opt/anvilonix-backups
  chmod -R a+rX,go-w /opt/anvilonix-backups
"

echo "==> Starting service"
incus exec "$CONTAINER" -- systemctl start anvilonix-backups

echo "==> Health check"
sleep 2
incus exec "$CONTAINER" -- curl -sf http://127.0.0.1:8080/healthz && echo || {
  echo "Health check failed — check: incus exec $CONTAINER -- journalctl -u anvilonix-backups -n 50" >&2
  exit 1
}

echo "==> Done"
