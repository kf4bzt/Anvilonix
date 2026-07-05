# Ansible Control Panel

Dark/neon web UI to manage Ansible playbooks across multiple folders. Runs **on the Ansible
controller**. Phase 1: playbook manager (execution, inventory editor, scheduler come next).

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
  with `-i`; otherwise ansible's defaults apply. (The in-app inventory editor arrives in Phase 3.)

## Run as a service

Copy `systemd/ansible-panel.service` to `/etc/systemd/system/`, adjust `WorkingDirectory`,
`User`, and `CONFIG_PATH`, then `systemctl enable --now ansible-panel`.
