#!/usr/bin/env bash
# The Docker-side equivalent of ArgoCD's auto-sync: polls this repo's main
# branch, and if it moved, redeploys each app whose directory changed. Run on
# a timer (see homelab-gitops-poll.timer) on the Docker host.
#
# Only apps already deployed on this host are touched. The poller never
# starts an app for the first time: run `docker compose up -d` in the app's
# directory once to opt it in. That keeps it from starting a second copy of an
# app that still runs somewhere else.
#
# An app whose docker-compose.yml pulls a published image (the normal case)
# is updated with `docker compose pull && up -d`; the version comes from
# IMAGE_TAG in its .env, or the default pinned in the compose file. An app
# whose compose file still has a `build:` section is rebuilt from source.
set -euo pipefail

APPS=(
  incus-control
  anvilonix-backups
  anvilonix-dashboard
  anvilonix-monitoring
  anvilonix-site
  homepage-bookmarks
  dashboard
  ansible-incus
)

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
  local app="$1" old_images
  # No --env-file needed: `docker compose` auto-loads "$app/.env", which sits
  # next to the compose file (gitignored, never committed).
  # Every step ends in `|| return 1`: bash ignores `set -e` inside a function
  # whose result is tested with `||`, as the loop below does.
  cd "$REPO_DIR/$app" || return 1
  if [ -z "$(docker compose ps -a -q 2>/dev/null)" ]; then
    echo "==> $app changed but is not deployed on this host; skipping"
    return 0
  fi
  old_images=$(docker compose images -q 2>/dev/null | sort -u)
  if grep -qE '^\s+build:' docker-compose.yml; then
    echo "==> $app changed; rebuilding from source and redeploying"
    docker compose build || return 1
  else
    echo "==> $app changed; pulling its image and redeploying"
    docker compose pull || return 1
  fi
  docker compose up -d || return 1
  # Remove the image the app ran before, now that nothing uses it. Docker
  # refuses (harmlessly) if it's still in use or shared with another app.
  for img in $old_images; do
    docker compose images -q | grep -qx "$img" || docker rmi "$img" >/dev/null 2>&1 || true
  done
}

STATUS=0
for app in "${APPS[@]}"; do
  if echo "$CHANGED" | grep -q "^$app/"; then
    # One app failing (a missing image tag, a bad .env) must not stop the rest.
    ( redeploy "$app" ) || { echo "!! $app redeploy failed" >&2; STATUS=1; }
  fi
done
exit "$STATUS"
