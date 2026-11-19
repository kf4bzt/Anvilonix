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
#
# An app that fails to redeploy is remembered in .git/gitops-poll-retry and
# tried again on every run until it succeeds, even when main hasn't moved since.
#
# A release commit reaches main while CI is still building its image, so before
# pulling, the poller checks that every image the app needs is in the registry.
# If one isn't yet, the app waits (retried every run, not reported as a
# failure); only after GITOPS_IMAGE_WAIT_SECONDS (default 30 minutes) of
# waiting does the run fail. Waits are timed in .git/gitops-poll-pending.
#
# To pause automatic deploys of one app (or the bundle), create a file named
# .gitops-hold in its directory; remove it to resume.
set -euo pipefail

APPS=(
  incus-control
  anvilonix-backups
  anvilonix-dashboard
  anvilonix-deploy
  anvilonix-gateway
  anvilonix-monitoring
  anvilonix-site
  homepage-bookmarks
  ansible-incus
  # The one-install bundle (deploy/anvilonix). Its compose.yml pins every app's version,
  # so a release commit redeploys it once CI has pushed the images.
  deploy/anvilonix
)

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
# Share the host-wide release lock with rollout.py, including git/config reads.
exec 9>"$REPO_DIR/.git/anvilonix-rollout.lock"
if ! flock -n 9; then
  echo "Another rollout or poll is active; skipping this poll."
  exit 0
fi

RETRY_FILE="$REPO_DIR/.git/gitops-poll-retry"
RETRY=$(cat "$RETRY_FILE" 2>/dev/null || true)
PENDING_FILE="$REPO_DIR/.git/gitops-poll-pending"
WAIT_LIMIT="${GITOPS_IMAGE_WAIT_SECONDS:-1800}"
NOW=$(date +%s)

BEFORE=$(git rev-parse HEAD)
git fetch origin main --quiet
git merge --ff-only origin/main --quiet

AFTER=$(git rev-parse HEAD)
if [ "$BEFORE" = "$AFTER" ]; then
  if [ -z "$RETRY" ]; then
    echo "$(date -Is) no change ($AFTER)"
    exit 0
  fi
  echo "$(date -Is) no change ($AFTER); retrying: $(echo $RETRY)"
  CHANGED=""
else
  echo "$(date -Is) $BEFORE -> $AFTER"
  CHANGED=$(git diff --name-only "$BEFORE" "$AFTER")
fi

redeploy() {
  local app="$1" old_images
  # Coordinated releases opt selected apps out of automatic recreation.
  local entry="" tag revision extra pin_app
  if [ -e "$REPO_DIR/.git/anvilonix-release-pins" ]; then
    if [ ! -f "$REPO_DIR/.git/anvilonix-release-pins" ] || [ ! -r "$REPO_DIR/.git/anvilonix-release-pins" ]; then
      echo "!! $app release pins cannot be read; refusing automatic deployment" >&2
      return 1
    fi
    if ! entry=$(awk -v app="$app" '$1 == app {print}' "$REPO_DIR/.git/anvilonix-release-pins" 2>/dev/null); then
      echo "!! $app release pins cannot be read; refusing automatic deployment" >&2
      return 1
    fi
  fi
  if [ -n "$entry" ]; then
    # Parse whitespace consistently (the helper writes tabs).
    read -r pin_app tag revision extra <<< "$entry"
    if [[ "$entry" == *$'\n'* || ! "$tag" =~ ^sha-[a-f0-9]{8}$ || ! "$revision" =~ ^[a-f0-9]{40}$ || "$tag" != "sha-${revision:0:8}" || -n "$extra" ]]; then
      echo "!! $app has an invalid release pin; refusing automatic deployment" >&2
      return 1
    fi
    echo "==> $app is pinned to $revision; automatic deployment skipped"
    return 0
  fi
  # No --env-file needed: `docker compose` auto-loads "$app/.env", which sits
  # next to the compose file (gitignored, never committed).
  # Every step ends in `|| return 1`: bash ignores `set -e` inside a function
  # whose result is tested with `||`, as the loop below does.
  cd "$REPO_DIR/$app" || return 1
  if [ -e .gitops-hold ]; then
    echo "==> $app changed but is on hold (.gitops-hold); skipping"
    return 0
  fi
  local compose_file=docker-compose.yml
  [ -f compose.yml ] && compose_file=compose.yml
  if [ -z "$(docker compose ps -a -q 2>/dev/null)" ]; then
    echo "==> $app changed but is not deployed on this host; skipping"
    return 0
  fi
  old_images=$(docker compose images -q 2>/dev/null | sort -u)
  if grep -qE '^\s+build:' "$compose_file"; then
    echo "==> $app changed; rebuilding from source and redeploying"
    docker compose build || return 1
  else
    local image missing=""
    for image in $(docker compose config --images) ; do
      docker manifest inspect "$image" >/dev/null 2>&1 || missing+=" $image"
    done
    if [ -n "$missing" ]; then
      echo "==> $app changed; waiting for$missing (not in the registry yet)"
      return 3
    fi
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
FAILED=()
WAITING=()
for app in "${APPS[@]}"; do
  if echo "$CHANGED" | grep -q "^$app/" || echo "$RETRY" | grep -qx "$app"; then
    # One app failing (a bad .env, a broken image) must not stop the rest.
    rc=0
    ( redeploy "$app" ) || rc=$?
    if [ "$rc" = 3 ]; then
      since=$(awk -v app="$app" '$1 == app {print $2}' "$PENDING_FILE" 2>/dev/null || true)
      since="${since:-$NOW}"
      WAITING+=("$app $since")
      FAILED+=("$app")
      if [ $((NOW - since)) -ge "$WAIT_LIMIT" ]; then
        echo "!! $app: its image is still missing after $(( (NOW - since) / 60 )) minutes; will keep retrying" >&2
        STATUS=1
      fi
    elif [ "$rc" != 0 ]; then
      echo "!! $app redeploy failed; will retry next run" >&2
      FAILED+=("$app")
      STATUS=1
    fi
  fi
done

if [ "${#FAILED[@]}" -gt 0 ]; then
  printf '%s\n' "${FAILED[@]}" > "$RETRY_FILE"
else
  rm -f "$RETRY_FILE"
fi
if [ "${#WAITING[@]}" -gt 0 ]; then
  printf '%s\n' "${WAITING[@]}" > "$PENDING_FILE"
else
  rm -f "$PENDING_FILE"
fi
exit "$STATUS"
