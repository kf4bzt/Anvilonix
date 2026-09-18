#!/usr/bin/env bash
# The Docker-side equivalent of ArgoCD's auto-sync: polls this repo's main
# branch, and if it moved, rebuilds and redeploys whichever of
# anvilonix-backups/incus-control actually changed. Run on a timer (see
# homelab-gitops-poll.timer) on the Docker host — this script does not touch
# the k8s cluster at all.
#
# Unlike the k8s flow (build+push to a registry, then bump a manifest to a
# new tag), build and deploy happen on the same host here, so there's no
# registry round-trip: a git pull that changes app source is enough to
# trigger a rebuild. You still develop/commit exactly the same way — this
# just replaces "kubectl apply via ArgoCD" with "docker compose build && up".
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"

BEFORE=$(git rev-parse HEAD)
git fetch origin main --quiet
git merge --ff-only origin/main --quiet

AFTER=$(git rev-parse HEAD)
if [ "$BEFORE" = "$AFTER" ]; then
  echo "$(date -Is) no change ($AFTER)"
  exit 0
fi
echo "$(date -Is) $BEFORE -> $AFTER"

CHANGED=$(git diff --name-only "$BEFORE" "$AFTER")

redeploy() {
  local app="$1"
  echo "==> $app changed — rebuilding and redeploying"
  # No --env-file needed: `docker compose` auto-loads "$app/.env" since that's
  # the same directory as the compose file (see export-from-k8s.sh, which
  # writes secrets there — .env is gitignored, never committed).
  ( cd "$app" && docker compose build && docker compose up -d )
  # Prune the now-unused previous image so these don't accumulate forever —
  # same spirit as k8s only keeping what's referenced, without a registry GC.
  docker image prune -f --filter "label=com.docker.compose.project=$app" >/dev/null 2>&1 || true
}

if echo "$CHANGED" | grep -q '^anvilonix-backups/'; then
  redeploy anvilonix-backups
fi
if echo "$CHANGED" | grep -q '^incus-control/'; then
  redeploy incus-control
fi
