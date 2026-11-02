#!/usr/bin/env bash
# Move Anvilonix Gateway (Caddy + Access verifier) from K3s to docker-host and
# connect the dashboard to it. Run on docker-host, as root, with kubectl
# pointed at K3s (deploy/docker/k3s-migration-access.yaml grants enough):
#
#   deploy/docker/migrate-anvilonix-gateway-from-k3s.sh
#
# It writes the gateway's config files and .env from the K3s ConfigMaps and
# Secret, scales the K3s gateway to 0, copies its state volume (applied
# configuration and certificates), changes the admin API origin saved in
# that configuration to the docker-host name, starts the gateway on ports 80
# and 443, and sets the dashboard's GATEWAY_* settings. NGINX Proxy Manager
# remains the front door; nothing points at the K3s gateway (192.168.1.181).
#
# Routes keep their current upstreams; repoint them to docker-host in the
# dashboard's Gateway panel afterwards.
#
# Rollback: docker compose down (here); cp the dashboard's .env.pre-gateway-<ts>
# back and docker compose up -d there; then
#   kubectl -n anvilonix-gateway scale deploy/anvilonix-gateway --replicas=1
# The K3s volume is only read.
set -euo pipefail

NS=anvilonix-gateway
HELPER=anvilonix-gateway-migrate
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP_DIR="$REPO/anvilonix-gateway"
DASH_DIR="$REPO/anvilonix-dashboard"
DOCKER_HOST_IP="${DOCKER_HOST_IP:-192.168.1.223}"
# As the K3s dashboard had it (GATEWAY_DNS_ZONE).
DNS_ZONE="${GATEWAY_DNS_ZONE:-timsseclab.com}"
OLD_ORIGIN=http://gateway-admin.anvilonix-gateway.svc.cluster.local:2019
NEW_ORIGIN=http://anvilonix-gateway:2019
STAMP=$(date +%Y%m%d-%H%M%S)
APP_UID=10001
umask 077

say() { echo "==> $*"; }
put() {
  case "$2" in *"'"*) echo "$1 contains a single quote; set it by hand" >&2; exit 1 ;; esac
  printf "%s='%s'\n" "$1" "$2"
}
set_env() {  # set_env FILE KEY=VALUE-line: replace the key, or append it
  local file="$1" line="$2" key=${2%%=*} tmp
  if grep -q "^$key=" "$file"; then
    tmp=$(mktemp)
    K="$key" L="$line" awk -F= '$1 == ENVIRON["K"] {print ENVIRON["L"]; next} {print}' "$file" > "$tmp"
    cat "$tmp" > "$file"; rm -f "$tmp"
  else
    printf '%s\n' "$line" >> "$file"
  fi
}
cm_key() { kubectl -n "$1" get configmap "$2" -o go-template="{{index .data \"$3\"}}"; }

cd "$APP_DIR"

# --- Preflight: nothing changes until all of these pass. ---
command -v kubectl >/dev/null || { echo "kubectl not found" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 not found" >&2; exit 1; }
docker network inspect anvilonix-net >/dev/null
[ -z "$(docker compose ps -a -q 2>/dev/null)" ] || { echo "the gateway already has containers here" >&2; exit 1; }
for port in 80 443; do
  ! ss -Hltn "sport = :$port" | grep -q . || { echo "port $port is already in use on this host" >&2; exit 1; }
done
[ -f "$DASH_DIR/.env" ] || { echo "$DASH_DIR/.env not found" >&2; exit 1; }
kubectl -n "$NS" get deploy anvilonix-gateway >/dev/null
trust_cm=$(kubectl -n "$NS" get deploy anvilonix-gateway -o jsonpath='{.spec.template.spec.volumes[?(@.name=="backend-trust")].configMap.name}')
access_cm=$(kubectl -n "$NS" get deploy anvilonix-gateway -o jsonpath='{.spec.template.spec.volumes[?(@.name=="access-profiles")].configMap.name}')
[ -n "$trust_cm" ] && [ -n "$access_cm" ] || { echo "could not find the gateway's trust/access ConfigMaps" >&2; exit 1; }
say "Pulling the published images"
docker compose pull

say "Writing config/ from the K3s ConfigMaps ($trust_cm, $access_cm, gateway-check-ca)"
[ -e config ] && mv config "config.pre-k3s-$STAMP"
mkdir -p config/backend-trust config/access config/ca
for key in $(kubectl -n "$NS" get configmap "$trust_cm" -o go-template='{{range $k, $v := .data}}{{$k}} {{end}}'); do
  cm_key "$NS" "$trust_cm" "$key" > "config/backend-trust/$key"
done
cm_key "$NS" "$access_cm" profiles.json > config/access/profiles.json
cm_key anvilonix-dashboard gateway-check-ca root.crt > config/ca/root.crt
for f in config/backend-trust/profiles.json config/access/profiles.json config/ca/root.crt; do
  [ -s "$f" ] || { echo "$f came out empty" >&2; exit 1; }
done
# Read by the gateway (uid 10001) and the dashboard (uid 10001); no secrets.
chown -R "$APP_UID:$APP_UID" config
chmod -R u=rwX,go=rX config

say "Writing .env"
if [ -f .env ]; then cp -p .env ".env.pre-k3s-$STAMP"; else cp .env.example .env; fi
set_env .env "$(put CLOUDFLARE_API_TOKEN "$(kubectl -n "$NS" get secret gateway-cloudflare-dns -o jsonpath='{.data.CLOUDFLARE_API_TOKEN}' | base64 -d)")"
set_env .env "$(put GATEWAY_ADMIN_ORIGIN "$NEW_ORIGIN")"
chmod 600 .env

STARTED=0
cleanup() {
  kubectl -n "$NS" delete pod "$HELPER" --ignore-not-found --wait=false >/dev/null 2>&1 || true
  if [ "$STARTED" != 1 ]; then
    echo "!! Migration failed before the gateway started here; scaling K3s back up" >&2
    kubectl -n "$NS" scale deploy/anvilonix-gateway --replicas=1 >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

say "Scaling the K3s gateway to 0"
kubectl -n "$NS" scale deploy/anvilonix-gateway --replicas=0 >/dev/null
kubectl -n "$NS" wait --for=delete pod -l app=anvilonix-gateway --timeout=120s >/dev/null || true

# The state volume is ReadWriteOnce, so read it through a short-lived pod
# using the gateway image already on the nodes, as uid 10001.
image=$(kubectl -n "$NS" get deploy anvilonix-gateway -o jsonpath='{.spec.template.spec.containers[?(@.name=="caddy")].image}')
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
    volumeMounts: [{name: state, mountPath: /state, readOnly: true}]
  volumes:
  - name: state
    persistentVolumeClaim: {claimName: gateway-state, readOnly: true}
EOF
kubectl -n "$NS" wait --for=condition=Ready "pod/$HELPER" --timeout=180s >/dev/null

say "Copying the state volume into ./state"
[ -e state ] && mv state "state.pre-k3s-$STAMP"
mkdir state
kubectl -n "$NS" exec "$HELPER" -- tar -C /state --exclude=./lost+found -cf - . | tar -C state -xf -
autosave=state/config/caddy/autosave.json
[ -s "$autosave" ] || { echo "copied state has no $autosave" >&2; exit 1; }

say "Changing the saved admin origin to $NEW_ORIGIN"
cp -p "$autosave" "$autosave.pre-k3s-$STAMP"
OLD="$OLD_ORIGIN" NEW="$NEW_ORIGIN" python3 - "$autosave" <<'EOF'
import json, os, sys
path = sys.argv[1]
config = json.load(open(path))
origins = config.get('admin', {}).get('origins')
if origins != [os.environ['OLD']]:
    sys.exit(f'unexpected admin origins in {path}: {origins}')
config['admin']['origins'] = [os.environ['NEW']]
json.dump(config, open(path, 'w'))
EOF
chown -R "$APP_UID:$APP_UID" state
chmod 700 state

say "Starting the gateway"
docker compose up -d
STARTED=1
admin=down
for _ in $(seq 1 30); do
  if docker exec anvilonix-gateway-access node -e "
    require('http').get({host:'127.0.0.1',port:2019,path:'/config/',headers:{Host:'anvilonix-gateway:2019',Origin:'$NEW_ORIGIN'}},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))" 2>/dev/null \
  && docker exec anvilonix-gateway-access node -e "fetch('http://127.0.0.1:8099/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    admin=up; break
  fi
  sleep 2
done
echo "    gateway admin API and access verifier: $admin"
[ "$admin" = up ] || { echo "check: docker compose logs (rollback steps are at the top of $0)" >&2; exit 1; }

say "Connecting the dashboard to the gateway"
cd "$DASH_DIR"
cp -p .env ".env.pre-gateway-$STAMP"
for line in \
  "$(put GATEWAY_ADMIN_URL "$NEW_ORIGIN")" \
  "$(put GATEWAY_HTTP_URL http://anvilonix-gateway:8080)" \
  "$(put GATEWAY_HTTPS_URL https://anvilonix-gateway:8443)" \
  "$(put GATEWAY_LAN_ADDRESS "$DOCKER_HOST_IP")" \
  "$(put GATEWAY_DNS_ZONE "$DNS_ZONE")" \
  "$(put GATEWAY_BACKEND_TRUST_FILE /etc/anvilonix-backend-trust/profiles.json)" \
  "$(put GATEWAY_ACCESS_FILE /etc/anvilonix-access/profiles.json)" \
  "$(put GATEWAY_CA_FILE /etc/anvilonix-gateway-ca/root.crt)"; do
  set_env .env "$line"
done
chmod 600 .env
docker compose up -d --force-recreate
for _ in $(seq 1 30); do
  curl -fsS -m 3 http://127.0.0.1:8083/healthz >/dev/null 2>&1 && break
  sleep 2
done
curl -fsS -m 3 http://127.0.0.1:8083/healthz >/dev/null || { echo "the dashboard did not come back; check: docker logs anvilonix-dashboard" >&2; exit 1; }

echo
echo "Done. The gateway serves ports 80 and 443 on $DOCKER_HOST_IP; the dashboard's"
echo "Gateway panel manages it again. Next: repoint the app routes there to"
echo "$DOCKER_HOST_IP and each app's published port."
