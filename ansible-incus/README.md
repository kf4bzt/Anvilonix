# Ansible Control Panel

Dark/neon web UI to manage and RUN Ansible playbooks and adhoc commands with live output, edit inventory,
schedule runs, get webhook notifications, lint, and work with Vault-encrypted files. Runs **on the Ansible
controller**.

> Design reference: see [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Setup

```bash
cd ansible-incus
npm install
npm run init        # create the first admin account (prompts for username + password)
mkdir -p data/playbooks
npm start           # http://<host>:8080
```

`npm run init` creates the **first admin** account (prompts for a username + password). If you're
upgrading from the single-password version, your existing password automatically becomes the `admin`
account on first start (no action needed).

Register additional playbook folders (e.g. the repo's `ansible/`) from **Settings**.

## Accounts & roles

Each person logs in with their own username + password. Three roles:

- **admin** — everything, including managing users, playbook folders, and config.
- **operator** — run playbooks & adhoc commands, edit playbooks/inventory, manage schedules, lint,
  and use Vault. Cannot manage users/folders/config.
- **viewer** — read-only: browse playbooks, watch live runs, and see history. No running or editing.

Admins manage users under **Settings → Users**; everyone can change their own password there. Runs and
schedules are attributed to the user who launched/created them.

Sessions are stateless signed cookies (7-day expiry), so demoting or deleting a user does not revoke an
already-active session immediately — the old access lasts until their cookie expires. To cut someone off
at once, rotate `sessionSecret` (invalidates every session).

Roles limit blast radius but this is still an RCE tool — keep it on the LAN / behind a VPN.

## Requirements

`ansible` and `ansible-playbook` must be installed and on the `PATH` of the account running the
app (the app shells out to them locally on the controller). Verify with `ansible --version`.

## Security

- Per-user accounts with bcrypt passwords (stored in `data/users.json`). Keep it on the LAN — never expose to the internet.
- `config.json` and `data/` are gitignored; never commit secrets or real inventories.

## Tests

```bash
npm test
```

## Running playbooks & adhoc commands

- **Run now** on a saved playbook streams live output to the Output console; **dry-run** adds `--check`.
- The **Adhoc** tab runs `ansible <pattern> -m <module> -a "<args>"` with live output.
- Every run (manual or adhoc) is recorded under **History** with its status, exit code, and full log.
- A run can be **cancelled** mid-flight. The app refuses to start a second run of the same target
  while one is in progress.
- If an inventory file exists at `config.inventoryPath` (`data/inventory.ini` by default) it is passed
  with `-i`; otherwise ansible's defaults apply. (See **Inventory** below.)

## Inventory

The **Inventory** tab edits the INI inventory at `config.inventoryPath` (`data/inventory.ini` by
default): add/remove groups and hosts and per-host vars (`key=value`). Group and host names
autocomplete in the **Adhoc** host-pattern field. When an inventory file is present it is passed to
runs with `-i`.

Editing preserves comments and `[group:vars]`/`[group:children]` blocks; host lines are normalized
to single-space `key=value` form on save. You can point `inventoryPath` at an existing inventory
(e.g. the repo's `ansible/hosts`) from Settings.

## Run as a service

Copy `systemd/ansible-panel.service` to `/etc/systemd/system/`, adjust `WorkingDirectory`,
`User`, and `CONFIG_PATH`, then `systemctl enable --now ansible-panel`.

## Schedules

The **Schedules** tab runs saved playbooks on a cron schedule (via `node-cron`, in-process). Add a
schedule (folder + playbook + cron expression), enable/disable it, or delete it; each entry records
its last result. Scheduling only fires **while the app is running** — pair it with the systemd unit
(see *Run as a service*) for always-on scheduling.

## Notifications

Set a webhook URL (Discord-compatible) and a trigger (`failure` / `success` / `both`) under
**Settings → Notifications**. When a run finishes (manual, adhoc, or scheduled) matching the trigger,
the app POSTs a short summary (type, target, exit code, duration, run id) to the webhook. Webhook
failures are swallowed and never affect the run.

## Linting

The editor's **Lint** button runs `ansible-lint` on the selected playbook and shows the output
(requires `ansible-lint` installed on the host / in the container).

## Vault

Set `vaultPasswordFile` in `config.json` to an `ansible-vault` password file. Opening a
vault-encrypted playbook (starts with `$ANSIBLE_VAULT`) shows a 🔒 bar: **Decrypt to edit** loads the
plaintext (`ansible-vault view`); saving with *save encrypted* checked re-encrypts the file
(`ansible-vault encrypt`). Runs pass `--vault-password-file` automatically when it's configured.

## Docker

Needs Docker Engine with the Compose plugin.

```bash
docker network create anvilonix-net                         # once per host; shared by the Anvilonix apps
cp config.example.json config.json
cp .env.example .env                                        # optional; defaults work
docker compose run --rm ansible-control-panel npm run init  # create the first admin
docker compose up -d
```

This runs the published image `registry.timsseclab.com/kf4bzt/homelab/ansible-incus`, at the version pinned in
`docker-compose.yml`. To run another version, set `IMAGE_TAG` in `.env`; to upgrade,
`docker compose pull && docker compose up -d`. It listens on port 8082 (`PUBLISH_PORT`).

Accounts, schedules and run history are stored in `./data`; back that folder up.

To build from source instead:
`docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

Mount your inventory / playbook folders as volumes as needed. Keep it on the LAN.
