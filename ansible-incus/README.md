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

## Security

- Single shared password (bcrypt). Keep it on the LAN — never expose to the internet.
- `config.json` and `data/` are gitignored; never commit secrets or real inventories.

## Tests

```bash
npm test
```

## Run as a service

Copy `systemd/ansible-panel.service` to `/etc/systemd/system/`, adjust `WorkingDirectory`,
`User`, and `CONFIG_PATH`, then `systemctl enable --now ansible-panel`.
