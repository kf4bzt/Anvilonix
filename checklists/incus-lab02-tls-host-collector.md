# incus-lab02 TLS Host Collector Checklist

This checklist moves incus-lab02's host collector from the old plain-HTTP agent to the pinned-HTTPS agent that incus-lab03 and incus-lab04 run, and registers it with Anvilonix Monitoring on docker-host. Until then Monitoring shows lab02's host collector as "Not configured".

**Assumptions & Environment-Specific Variables:**
- `incus-lab02` — `192.168.1.214`, collector port `9108`.
- `incus-lab03` — reference host with a working TLS collector.
- `docker-host` — `192.168.1.223`, runs anvilonix-monitoring from `~/git/homelab/anvilonix-monitoring`.
- Incus cluster ID in Monitoring node IDs: `7de22fe8faa9ab1c0d7630a7`.
- `<FINGERPRINT>` — SHA-256 of lab02's new collector certificate (Phase 5).
- `<TOKEN>` — lab02's new collector token (Phase 4).

**Why the agent comes from lab03:** the TLS `host_agent.py` is not in git. `anvilonix-monitoring/agent/host_agent.py` is the older plain-HTTP agent, and the bundles that installed lab03/lab04 (built under `~/.local/share/anvilonix-host-collectors/20261012/`) no longer exist. What is known about the TLS agent: it reads `/etc/anvilonix-host-agent.env`, serves the certificate in `/etc/anvilonix-host-agent/server.{crt,key}`, runs as `anvilonix-host-agent`, and its certificate must be valid for `HOST_AGENT_BIND` (`agent/check-local.py` verifies that).

**Prerequisite:** lab03 and lab04 allow docker-host. `HOST_AGENT_ALLOWED_IPS` in their `/etc/anvilonix-host-agent.env` must include `192.168.1.223`, followed by a restart of `anvilonix-host-agent`. Without it, Monitoring and anvilonix-backups on docker-host show those collectors as unavailable.

---

## Phase 1: Inspect the Reference Collector (incus-lab03)

- [ ] List the setting names lab03 uses (names only, no values):
  ```bash
  grep -o '^[A-Z_]*=' /etc/anvilonix-host-agent.env
  ```
- [ ] Find how the agent loads TLS and which settings it reads:
  ```bash
  grep -n -i 'ssl\|cert\|environ' /opt/anvilonix-monitoring/host_agent.py
  systemctl cat anvilonix-host-agent
  ```
- [ ] Record any setting names beyond `HOST_AGENT_TOKEN`, `HOST_AGENT_BIND`, `HOST_AGENT_PORT`, `HOST_FILESYSTEMS` and `HOST_AGENT_ALLOWED_IPS`; lab02 needs them too (Phase 4).
- [ ] Copy the agent and its unit to lab02's `/root/`:
  - `/opt/anvilonix-monitoring/host_agent.py`
  - `/etc/systemd/system/anvilonix-host-agent.service`
- [ ] Copy `anvilonix-monitoring/agent/check-local.py` from this repo to lab02's `/root/`.

---

## Phase 2: Back Up the Old Collector (incus-lab02, as root)

- [ ] **Verification**: Confirm the short hostname matches what Monitoring will check:
  ```bash
  hostname -s    # must print incus-lab02
  ```
- [ ] See what is installed now:
  ```bash
  systemctl list-units --all 'anvilonix-host-agent*'
  ```
- [ ] Save the current files (root-only; the env file holds a token):
  ```bash
  tar -cpf /root/host-agent-before-tls.tar $(ls -d /etc/anvilonix-host-agent.env /opt/anvilonix-monitoring /etc/systemd/system/anvilonix-host-agent*.service 2>/dev/null)
  chmod 600 /root/host-agent-before-tls.tar
  ```
- [ ] Stop the old collector:
  ```bash
  systemctl stop anvilonix-host-agent
  ```

---

## Phase 3: Install the Agent, Unit and Service User

- [ ] Create the unprivileged service user if it does not exist:
  ```bash
  id anvilonix-host-agent || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin anvilonix-host-agent
  ```
- [ ] Install the files copied from lab03:
  ```bash
  install -d -m 0755 /opt/anvilonix-monitoring
  install -m 0644 /root/host_agent.py /opt/anvilonix-monitoring/host_agent.py
  install -m 0644 /root/anvilonix-host-agent.service /etc/systemd/system/anvilonix-host-agent.service
  ```

---

## Phase 4: Certificate and Settings

- [ ] Create a certificate valid for lab02's address:
  ```bash
  install -d -m 0750 -o root -g anvilonix-host-agent /etc/anvilonix-host-agent
  cd /etc/anvilonix-host-agent
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 825 \
    -subj /CN=incus-lab02 -addext "subjectAltName=IP:192.168.1.214,DNS:incus-lab02" \
    -keyout server.key -out server.crt
  chown root:anvilonix-host-agent server.crt server.key
  chmod 0640 server.crt server.key
  ```
- [ ] Write the settings file with a new token:
  ```bash
  umask 077
  cat > /etc/anvilonix-host-agent.env <<EOF
  HOST_AGENT_TOKEN=$(openssl rand -hex 32)
  HOST_AGENT_BIND=192.168.1.214
  HOST_AGENT_PORT=9108
  HOST_FILESYSTEMS='["/", "/var/lib/incus"]'
  HOST_AGENT_ALLOWED_IPS=192.168.1.223
  EOF
  ```
- [ ] Add any extra settings recorded in Phase 1, using lab03's values where they are not host-specific.
- [ ] Adjust `HOST_FILESYSTEMS` if lab02's mount points differ.

---

## Phase 5: Start and Verify Locally

- [ ] Start the collector:
  ```bash
  systemctl daemon-reload
  systemctl enable --now anvilonix-host-agent
  ```
- [ ] **Verification**: Run the authenticated TLS check:
  ```bash
  python3 /root/check-local.py    # expect: Local authenticated TLS health check passed.
  ```
  If it fails: `journalctl -u anvilonix-host-agent -n 30`.
- [ ] Record `<FINGERPRINT>`:
  ```bash
  openssl x509 -in /etc/anvilonix-host-agent/server.crt -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f
  ```
- [ ] Record `<TOKEN>`:
  ```bash
  grep ^HOST_AGENT_TOKEN= /etc/anvilonix-host-agent.env
  ```

**Rollback:**
```bash
systemctl stop anvilonix-host-agent
tar -C / -xpf /root/host-agent-before-tls.tar
systemctl daemon-reload
systemctl start anvilonix-host-agent
```

---

## Phase 6: Register lab02 with Monitoring (docker-host, as root)

- [ ] **Verification**: In Monitoring, open lab02's **View node** details and confirm "Node ID (for host collector)" is `["7de22fe8faa9ab1c0d7630a7","incus-lab02"]`. If it differs, use that value in the script below.
- [ ] Keep a copy of the current settings:
  ```bash
  cd ~/git/homelab/anvilonix-monitoring
  cp -p .env .env.pre-lab02
  ```
- [ ] Add lab02 to `HOST_AGENTS_JSON` and store its token. This also removes the old plain-HTTP `HOST_AGENT_TOKEN_INCUS_LAB02`:
  ```bash
  FP='<FINGERPRINT>' TOKEN='<TOKEN>' python3 - <<'EOF'
  import json, os, re
  p = '.env'; s = open(p).read()
  m = re.search(r"^HOST_AGENTS_JSON='(.*)'$", s, re.M)
  agents = [a for a in json.loads(m.group(1)) if a.get('hostname') != 'incus-lab02']
  agents.append({"nodeId": json.dumps(["7de22fe8faa9ab1c0d7630a7", "incus-lab02"], separators=(',', ':')),
                 "url": "https://192.168.1.214:9108/v1/resources", "fingerprint": os.environ['FP'],
                 "hostname": "incus-lab02", "tokenEnv": "ANVILONIX_COLLECTOR_INCUS_LAB02_TOKEN"})
  s = s.replace(m.group(0), "HOST_AGENTS_JSON='" + json.dumps(agents, separators=(',', ':')) + "'")
  s = re.sub(r"^ANVILONIX_COLLECTOR_INCUS_LAB02_TOKEN=.*\n?", "", s, flags=re.M)
  s = re.sub(r"^HOST_AGENT_TOKEN_INCUS_LAB02=.*\n?", "", s, flags=re.M)
  open(p, 'w').write(s.rstrip('\n') + "\nANVILONIX_COLLECTOR_INCUS_LAB02_TOKEN='" + os.environ['TOKEN'] + "'\n")
  EOF
  ```
- [ ] Recreate the container so it reads the new settings:
  ```bash
  docker compose up -d --force-recreate
  ```
- [ ] **Verification**: Within about 30 seconds (two 15-second polls), lab02's host collector shows connected and host CPU appears. If not: `docker logs --tail 30 anvilonix-monitoring`.

**Rollback:** `cp -p .env.pre-lab02 .env && docker compose up -d --force-recreate`.

---

## Phase 7: Optional and Follow-up

- [ ] Register lab02 with anvilonix-backups too: add an entry to its `ANVILONIX_HOST_COLLECTORS` (sourceId + Incus member name, the same HTTPS URL, `<FINGERPRINT>` and `<TOKEN>`).
- [ ] Delete `/root/host_agent.py`, `/root/anvilonix-host-agent.service` and `/root/check-local.py` on lab02. Keep `/root/host-agent-before-tls.tar` until the collector has run cleanly for a while, then delete it (it holds the old token).
- [ ] Commit lab03's TLS `host_agent.py` and unit into `anvilonix-monitoring/agent/`, so future installs don't depend on copying from a host.
