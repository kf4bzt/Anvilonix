# Ansible Control Panel

Dark/neon web UI to manage and RUN Ansible playbooks and adhoc commands with live output. Runs **on the Ansible
controller**. (Inventory editor and scheduler come in later phases.)

## Setup

```bash
cd ansible-incus
npm install
npm run init        # set a login password (writes config.json)
mkdir -p data/playbooks
npm start           # http://<host>:8080
```

Register additional playbook folders (e.g. the repo's `ansible/`) from **Settings**.

## Requirements

`ansible` and `ansible-playbook` must be installed and on the `PATH` of the account running the
app (the app shells out to them locally on the controller). Verify with `ansible --version`.

## Security

- Single shared password (bcrypt). Keep it on the LAN — never expose to the internet.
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
