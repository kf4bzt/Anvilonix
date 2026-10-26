#!/usr/bin/env bash
set -Eeuo pipefail
bundle_dir="$(cd -- "$(dirname -- "$0")" && pwd)"
expected_host="$(cat "$bundle_dir/expected-host")"
if [ "$(id -u)" -ne 0 ]; then echo 'Run this installer with sudo.' >&2; exit 1; fi
if [ "$(hostname -s)" != "$expected_host" ]; then echo 'Bundle hostname does not match this host.' >&2; exit 1; fi
command -v python3 >/dev/null || { echo 'Python 3 is required.' >&2; exit 1; }
upgrade=false
case "${1:-}" in
  '') ;;
  --upgrade-existing) upgrade=true ;;
  *) echo 'Unknown installer option.' >&2; exit 1 ;;
esac
[ "$#" -le 1 ] || exit 1
managed_files=(
  etc/anvilonix-host-agent.env
  opt/anvilonix-monitoring/host_agent.py
  etc/systemd/system/anvilonix-host-agent.service
  etc/anvilonix-host-agent/server.crt
  etc/anvilonix-host-agent/server.key
)
for file in "${managed_files[@]}"; do
  [ ! -L "/$file" ] || { echo 'Refusing a symlink at a managed file.' >&2; exit 1; }
done
if [ -e /etc/anvilonix-host-agent.env ] || [ -e /etc/systemd/system/anvilonix-host-agent.service ]; then
  if [ "$upgrade" != true ]; then
    echo 'An existing collector configuration was found. Review it before replacing it.' >&2; exit 1
  fi
  # Upgrade only the known Anvilonix service layout, not an arbitrary daemon.
  [ "$(systemctl show anvilonix-host-agent.service -p User --value)" = anvilonix-host-agent ]
  [ "$(systemctl show anvilonix-host-agent.service -p Group --value)" = anvilonix-host-agent ]
  grep -Fxq 'ExecStart=/usr/bin/python3 /opt/anvilonix-monitoring/host_agent.py' /etc/systemd/system/anvilonix-host-agent.service
  grep -q 'HOST_AGENT_TOKEN' /opt/anvilonix-monitoring/host_agent.py
  [ -f /etc/anvilonix-host-agent.env ]
  [ "$(stat -c %u /etc/anvilonix-host-agent.env)" = 0 ]
  was_active=false
  if systemctl is-active --quiet anvilonix-host-agent; then was_active=true; fi
  umask 077
  backup_dir="$(mktemp -d /var/backups/anvilonix-host-agent.XXXXXXXX)"
  existing_files=()
  for file in "${managed_files[@]}"; do
    if [ -e "/$file" ]; then existing_files+=("$file"); fi
  done
  tar -C / -cpf "$backup_dir/previous.tar" -- "${existing_files[@]}"
  rollback() {
    failure=$?
    trap - ERR
    set +e
    echo 'Collector upgrade failed; restoring previous files.' >&2
    systemctl stop anvilonix-host-agent
    for file in "${managed_files[@]}"; do rm -f -- "/$file"; done
    tar -C / -xpf "$backup_dir/previous.tar"
    systemctl daemon-reload
    if [ "$was_active" = true ]; then systemctl start anvilonix-host-agent; fi
    printf 'Previous files retained in %s/previous.tar. Verify service status.\n' "$backup_dir" >&2
    exit "$failure"
  }
  trap rollback ERR
  printf 'Previous collector saved in %s/previous.tar.\n' "$backup_dir"
  systemctl stop anvilonix-host-agent
fi
if id anvilonix-host-agent >/dev/null 2>&1; then
  [ "$(id -u anvilonix-host-agent)" -ne 0 ] || exit 1
else
  useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin anvilonix-host-agent
fi
install -d -m 0755 /opt/anvilonix-monitoring
install -m 0644 "$bundle_dir/host_agent.py" /opt/anvilonix-monitoring/host_agent.py
install -d -m 0750 -o root -g anvilonix-host-agent /etc/anvilonix-host-agent
install -m 0640 -o root -g anvilonix-host-agent "$bundle_dir/server.crt" /etc/anvilonix-host-agent/server.crt
install -m 0640 -o root -g anvilonix-host-agent "$bundle_dir/server.key" /etc/anvilonix-host-agent/server.key
install -m 0600 "$bundle_dir/agent.env" /etc/anvilonix-host-agent.env
install -m 0644 "$bundle_dir/anvilonix-host-agent.service" /etc/systemd/system/anvilonix-host-agent.service
systemctl daemon-reload
systemctl enable anvilonix-host-agent
systemctl restart anvilonix-host-agent
# Confirm the authenticated TLS endpoint, not only an immediately active process.
python3 "$bundle_dir/check-local.py"
systemctl is-active --quiet anvilonix-host-agent
printf 'Read-only TLS collector installed on %s. Check host collectors in Protection.\n' "$expected_host"
trap - ERR
