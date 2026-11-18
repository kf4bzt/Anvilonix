#!/usr/bin/env bash
# Tests deploy/anvilonix/init.sh in a scratch copy: secrets generated once and kept,
# profiles and their internal addresses, file modes, the client certificate, and refusal
# of unknown apps. Needs bash and openssl; no Docker daemon (runs with --no-network).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
cp "$here/compose.yml" "$here/compose.ports.yml" "$here/.env.example" "$here/init.sh" "$work/"
cd "$work"
fail() { echo "FAIL: $*" >&2; exit 1; }
get() { awk -F= -v k="$1" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' .env; }

./init.sh --no-network backups hosts >/dev/null
[ "$(stat -c %a .env)" = 600 ] || fail ".env is not mode 0600"
secrets="$(sed -n 's/^SECRETS="\(.*\)"/\1/p' init.sh)"
for k in $secrets; do [[ "$(get "$k")" =~ ^[0-9a-f]{64}$ ]] || fail "$k was not generated"; done
[ "$(get COMPOSE_PROFILES)" = "backups,hosts" ] || fail "profiles not set"
[ "$(get DASHBOARD_BACKUPS_URL)" = "http://anvilonix-backups:8080" ] || fail "backups URL not set"
[ "$(get DASHBOARD_HOSTS_URL)" = "http://anvilonix-hosts:8086" ] || fail "hosts URL not set"
[ -z "$(get DASHBOARD_MONITORING_URL)" ] || fail "monitoring URL set without its profile"
[ "$(stat -c %a data/control/tls/client.key)" = 600 ] || fail "client key is not mode 0600"
openssl x509 -in data/control/tls/client.crt -noout -subject | grep -q anvilonix-control || fail "no client certificate"

before="$(md5sum .env data/control/tls/client.crt)"
./init.sh --no-network >/dev/null
[ "$(md5sum .env data/control/tls/client.crt)" = "$before" ] || fail "a re-run changed secrets, profiles or the certificate"

set_key() { sed -i "s/^$1=.*/$1=$2/" .env; }
set_key HOSTS_TOKEN kept-by-the-administrator
./init.sh --no-network none >/dev/null
[ "$(get HOSTS_TOKEN)" = kept-by-the-administrator ] || fail "an existing secret was replaced"
[ -z "$(get COMPOSE_PROFILES)" ] && [ -z "$(get DASHBOARD_BACKUPS_URL)" ] || fail "none did not turn the optional apps off"

if ./init.sh --no-network bogus >/dev/null 2>&1; then fail "an unknown app was accepted"; fi
echo "init.sh: all checks passed"
