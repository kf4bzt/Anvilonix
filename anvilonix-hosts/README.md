# Anvilonix Hosts

A headless runner that reaches Incus hosts over SSH with its own dedicated key and
runs fixed, checked-in Ansible playbooks. Its only client is
[Anvilonix Dashboard](../anvilonix-dashboard), which shows it under **Host access**
and in the **Updates** panel.

Incus Control talks only to the Incus API, which cannot run `apt` on a host or
upgrade the Incus daemon. This service fills that gap without giving Control or the
Dashboard SSH access. See the
[design](../docs/superpowers/specs/2026-11-18-anvilonix-host-updates-design.md).

**v0.1 (step 1 of the design) is read-only.** It sets up host access and scans each
host for:
- pending OS packages, and how many are security updates,
- whether a reboot is required,
- installed and candidate `incus` versions, and whether the Zabbly repository is a source,
- kernel and uptime, and the Incus server name (checked against the member it is mapped to).

The scan changes nothing on the host apart from refreshing the apt package lists.
Updating hosts comes in later releases.

## Install with Docker

Needs Docker Engine with the Compose plugin, the shared `anvilonix-net` network and a
Dashboard on the same network.

```bash
mkdir -p data && sudo chown 10001:10001 data  # the container runs as uid 10001
cp .env.example .env                          # then set HOSTS_TOKEN and HOSTS_SOURCE_ADDRESS
docker compose up -d
```

Then set the same token for the Dashboard, in `anvilonix-dashboard/.env`, and restart it:

```bash
HOSTS_URL=http://anvilonix-hosts:8086
HOSTS_TOKEN=<the same value>
```

No host port is published. The container listens on 8086 on `anvilonix-net` only.

## Settings

| Variable | Default | Purpose |
|---|---|---|
| `HOSTS_TOKEN` | required | Bearer token the Dashboard sends. At least 32 characters: `openssl rand -hex 32`. |
| `HOSTS_SOURCE_ADDRESS` | empty | The address or CIDR range Incus hosts see this runner connect from, usually the Docker host's LAN address. When set, the setup script only accepts the key from there. |
| `SCAN_INTERVAL_HOURS` | `6` | Hours between scheduled scans of every set-up host; `0` turns them off. The first one runs 2 minutes after start. |

## Setting up a host

In the Dashboard, open **Host access**:

1. Copy the setup script and run it once on each Incus host, as a user with sudo. It:
   - creates a system user `anvilonix-hosts`,
   - installs the runner's public key, with forwarding disabled (and limited to
     `HOSTS_SOURCE_ADDRESS` when set),
   - adds `/etc/sudoers.d/anvilonix-hosts` with passwordless sudo, which Ansible
     `become` needs, and checks it with `visudo`.
2. Enter the member's SSH address and click **Fetch host key**.
3. Compare the fingerprint with the host
   (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`), then **Trust this key**.
4. **Scan** it.

The Dashboard only accepts members that Incus Control lists for that connection. A
standalone server has one entry, shown as "This server".

## Security

- The private key is generated on first start in `data/ssh/` (mode 0600) and never
  leaves the container. The API only returns the public key.
- Host keys are pinned after an explicit review. `known_hosts` is rebuilt from the
  pinned keys for every run, with `StrictHostKeyChecking=yes`. A host whose key
  changes fails every scan until it is removed and set up again.
- Only playbooks shipped in the image run, with parameters checked against the
  inventory. There are no ad-hoc commands.
- Every `/api` call needs the token. `/healthz` reports only the version.
- Removing a host here does not remove its authorized key. Delete
  `~anvilonix-hosts/.ssh/authorized_keys` on the host, or the user, to revoke access.

## Data

`./data` holds the SSH key pair, `inventory.json` (addresses and pinned host keys),
`scan.json` (latest result per host) and `runs/` (the last 50 runs with their logs).
Back it up with the other app data. Losing it means running the setup script on
every host again.

## API

All `/api` routes need `Authorization: Bearer <HOSTS_TOKEN>`.

| Route | Purpose |
|---|---|
| `GET /healthz` | Liveness and version (no token). |
| `GET /api/key` | Public key, fingerprint, source address and setup script. |
| `GET /api/hosts` | Inventory (fingerprints only), latest results, whether a run is active. |
| `POST /api/keyscan` | `{address, port}`: fetch host keys for review. Returns a review id, valid for 10 minutes. |
| `PUT /api/hosts/:connection/:member` | `{reviewId, fingerprint, user}`: pin a reviewed key to a member. |
| `DELETE /api/hosts/:connection/:member` | Remove a host and its results. |
| `POST /api/scan` | `{connection?, member?, user}`: run the scan and return its results. One run at a time; 409 while busy. |
| `GET /api/runs`, `GET /api/runs/:id/log` | Recent runs and their logs. |

## Development

```bash
npm install
npm test
HOME=/tmp ansible-playbook --syntax-check -i localhost, playbooks/scan.yml
```

Tests use a fake `ansible-playbook`. The key and setup-script tests need
`ssh-keygen` and are skipped without it.
