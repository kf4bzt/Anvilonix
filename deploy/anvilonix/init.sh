#!/usr/bin/env bash
# Prepares the Anvilonix one-install. Safe to run again at any time:
#   - creates .env from .env.example (mode 0600) if it is missing,
#   - fills every empty secret with a random value and never replaces one that is set,
#   - sets the optional apps when given (`./init.sh backups hosts`, or `./init.sh none`),
#     and otherwise keeps the current choice,
#   - creates the data folders, owned by the uid the images run as,
#   - creates Incus Control's client certificate if it is missing and prints its
#     fingerprint for trusting on Incus,
#   - creates the shared anvilonix-net Docker network (skip with --no-network).
set -euo pipefail
umask 077
cd "$(dirname "$0")"

PROFILES_ALL="backups monitoring deploy hosts"
APP_UID=10001
SECRETS="CONTROL_SESSION_SECRET CONTROL_BACKUP_SECRET DASHBOARD_SESSION_SECRET BACKUPS_SESSION_SECRET BACKUPS_SECRET BACKUPS_STATUS_TOKEN BACKUPS_TRIGGER_TOKEN MONITORING_TOKEN MONITOR_PASSWORD DEPLOY_SESSION_SECRET HOSTS_TOKEN"

usage() {
  echo "Usage: $0 [--no-network] [none | backups monitoring deploy hosts ...]"
  echo "  With no app names, the optional apps already chosen in .env are kept."
}

network=1 profiles_given=0 profiles=()
for arg in "$@"; do
  case "$arg" in
    --no-network) network=0 ;;
    -h|--help) usage; exit 0 ;;
    none) profiles_given=1 ;;
    backups|monitoring|deploy|hosts) profiles_given=1; profiles+=("$arg") ;;
    *) echo "Unknown option or app: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

command -v openssl >/dev/null || { echo "openssl is required" >&2; exit 1; }

# --- .env -----------------------------------------------------------------------------
if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env from .env.example"
fi
chmod 600 .env

get() { awk -F= -v k="$1" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' .env; }
set_key() {
  local tmp; tmp="$(mktemp .env.XXXXXX)"
  awk -v k="$1" -v v="$2" 'BEGIN { done = 0 } $0 ~ "^" k "=" { print k "=" v; done = 1; next } { print } END { if (!done) print k "=" v }' .env > "$tmp"
  chmod 600 "$tmp"; mv "$tmp" .env
}

generated=0
for key in $SECRETS; do
  if [ -z "$(get "$key")" ]; then set_key "$key" "$(openssl rand -hex 32)"; generated=$((generated + 1)); fi
done
echo "Secrets: $generated generated, the rest kept."

# --- Optional apps ----------------------------------------------------------------------
if [ "$profiles_given" = 1 ]; then
  joined="$(IFS=,; echo "${profiles[*]:-}")"
  set_key COMPOSE_PROFILES "$joined"
fi
enabled=",$(get COMPOSE_PROFILES),"
on() { case "$enabled" in *",$1,"*) return 0 ;; *) return 1 ;; esac; }
# The Dashboard and Control link an optional app only while its profile is on, so an app
# you do not run is not reported as unavailable.
if on backups; then set_key CONTROL_BACKUPS_URL http://anvilonix-backups:8080; set_key DASHBOARD_BACKUPS_URL http://anvilonix-backups:8080
else set_key CONTROL_BACKUPS_URL ""; set_key DASHBOARD_BACKUPS_URL ""; fi
if on monitoring; then set_key DASHBOARD_MONITORING_URL http://anvilonix-monitoring:8090; else set_key DASHBOARD_MONITORING_URL ""; fi
if on deploy; then set_key DASHBOARD_DEPLOY_URL http://anvilonix-deploy:8082; else set_key DASHBOARD_DEPLOY_URL ""; fi
if on hosts; then set_key DASHBOARD_HOSTS_URL http://anvilonix-hosts:8086; else set_key DASHBOARD_HOSTS_URL ""; fi
echo "Optional apps: $(get COMPOSE_PROFILES | sed 's/^$/none/; s/,/, /g')"

# --- Data folders -------------------------------------------------------------------------
owned_dir() {
  if [ ! -d "$1" ]; then
    mkdir -p "$1"
    if [ "$(id -u)" = 0 ]; then chown "$APP_UID:$APP_UID" "$1"; fi
  fi
}
for d in data data/control data/control/tls data/dashboard data/backups data/backups/data data/backups/storage data/deploy data/hosts; do owned_dir "$d"; done
chmod 755 data
if [ "$(id -u)" != 0 ] && [ "$(stat -c %u data/control)" != "$APP_UID" ]; then
  echo "Note: run this as root, or chown -R $APP_UID:$APP_UID data, so the containers can write their data." >&2
fi

# --- Incus Control's client certificate ---------------------------------------------------
crt=data/control/tls/client.crt key=data/control/tls/client.key
if [ ! -f "$crt" ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:secp384r1 -nodes -days 3650 \
    -keyout "$key" -out "$crt" -subj "/CN=anvilonix-control" 2>/dev/null
  chmod 600 "$key"; chmod 644 "$crt"
  if [ "$(id -u)" = 0 ]; then chown "$APP_UID:$APP_UID" "$key" "$crt"; fi
  echo "Created Incus Control's client certificate."
fi
fingerprint="$(openssl x509 -in "$crt" -noout -fingerprint -sha256 | cut -d= -f2)"

# --- Network ------------------------------------------------------------------------------
if [ "$network" = 1 ]; then
  if docker network inspect anvilonix-net >/dev/null 2>&1; then :; else docker network create anvilonix-net >/dev/null && echo "Created the anvilonix-net network."; fi
fi

cat <<EOF

Next:
  1. Trust Control's certificate on each Incus server (copy $PWD/$crt there first):
       incus config trust add-certificate client.crt
     Fingerprint: $fingerprint
  2. Start:  docker compose up -d
  3. Open the Dashboard on port $(get DASHBOARD_PORT | sed 's/^$/8083/') and create the first administrator with the
     one-time setup token in data/control/setup-token (also in: docker compose logs incus-control | grep '\[setup\]').
     Its Set up Anvilonix page then walks you through connecting Incus.
EOF
