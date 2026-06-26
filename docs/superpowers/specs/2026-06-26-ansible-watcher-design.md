# Ansible Playbook Auto-Commit Watcher — Design Spec

**Date:** 2026-06-26  
**Status:** Approved

## Overview

A Python daemon that watches a local Ansible playbook directory for file changes and automatically commits and pushes them to a Forgejo repository. A one-time bootstrap script handles repo creation and initial git setup.

## Goals

- Real-time detection of file changes via inotify (`watchdog` library)
- Debounced commits: wait for a 30-second quiet period before committing, to avoid noisy history
- Commit messages include changed filenames and a timestamp
- Runs continuously as a systemd service
- Forgejo repo is created programmatically via the Forgejo REST API

## Non-Goals

- Does not pull or merge remote changes
- Does not force-push or auto-resolve git conflicts
- Does not watch files outside the ansible directory

## File Layout

```
ansible-watcher/
  setup.py                   # one-time bootstrap: create Forgejo repo, init local git
  watcher.py                 # the daemon
  config.toml                # forgejo URL, token, repo name, watch path, debounce seconds
  ansible-watcher.service    # systemd unit file
```

`config.toml` must be `chmod 600` — it contains the Forgejo API token.

## Configuration (`config.toml`)

```toml
[forgejo]
url = "https://forgejo.example.com"
token = "your-api-token"
user = "your-username"
repo = "ansible-playbooks"

[watcher]
watch_path = "/home/kf4bzt/homelab/ansible"
debounce_seconds = 30
branch = "main"
watch_extensions = [".yml", ".yaml", ".cfg", ".ini", ".j2"]
```

## Phase 1 — Bootstrap (`setup.py`)

Run once manually to initialize the repo.

**Steps:**
1. Read `config.toml`
2. POST to `GET /api/v1/repos/{user}/{repo}` — check if repo already exists
3. If not, POST to `/api/v1/user/repos` to create it (private by default)
4. `git init` in `watch_path` (skip if `.git` already exists; if it exists with a different remote, warn and exit — do not overwrite)
5. Create `.gitignore` in `watch_path` excluding sensitive files:
   ```
   *.vault
   vault_pass*
   *.key
   *.pem
   .retry
   ```
6. Set git remote: `https://<user>:<token>@<forgejo-host>/<user>/<repo>.git`
7. Stage all existing files, make initial commit, push to `main`

**Failure behavior:** Any API or git error prints a clear message and exits non-zero. No partial state is left silently.

## Phase 2 — Daemon (`watcher.py`)

Runs continuously, managed by systemd.

**Startup:**
1. Read `config.toml`
2. Validate that `watch_path` exists — exit with clear error if not
3. Start `watchdog` observer on `watch_path` (recursive)

**On file event (create / modify / delete) matching watched extensions:**
1. Cancel any pending debounce timer
2. Record the filename that changed
3. Start a new 30-second timer

**When debounce timer fires:**
1. Check `git status` — if tree is clean, skip silently
2. `git add -A`
3. Collect list of changed filenames from `git diff --cached --name-only`
4. Build commit message: `auto: <file1>, <file2> @ 2026-06-26 14:32:05`
5. `git commit -m "<message>"`
6. `git push origin main`
7. Log success to stdout (captured by journald)

**Push failure:** Log the error, leave the working tree as-is. The next file change will trigger a new debounce cycle and retry, picking up all accumulated changes.

**Git conflict (remote diverged):** Log a warning, skip the push. Require manual resolution. The daemon never force-pushes.

## Authentication

The Forgejo token is embedded in the git remote URL:

```
https://<user>:<token>@forgejo.example.com/<user>/ansible-playbooks.git
```

This avoids interactive credential prompts. `config.toml` is the single source of truth and must be protected with `chmod 600`.

## systemd Unit (`ansible-watcher.service`)

```ini
[Unit]
Description=Ansible Playbook Auto-Commit Watcher
After=network.target

[Service]
Type=simple
ExecStart=/usr/bin/python3 /opt/ansible-watcher/watcher.py
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
```

View logs: `journalctl -u ansible-watcher -f`

## Dependencies

- Python 3.x (system)
- `watchdog` — filesystem event library (`pip install watchdog`)
- `tomllib` — TOML parsing (stdlib in Python 3.11+; `pip install tomli` for older)
- `requests` — Forgejo API calls during bootstrap (`pip install requests`)
- `git` — system git

## Testing

1. Run `setup.py` — verify the repo appears in Forgejo with an initial commit
2. Start `watcher.py`, edit a `.yml` file, wait 30 seconds — verify commit appears in Forgejo with correct message format
3. Edit multiple files within 30 seconds — verify a single commit covers all changes
4. Set an invalid token, trigger a change — verify daemon logs the error and does not crash
5. Restore valid token, trigger another change — verify retry succeeds
