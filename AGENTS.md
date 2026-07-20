# Repository Guidelines

## Project Structure & Module Organization

- `ansible/` contains homelab playbooks, example inventory, and Ansible-specific documentation. Keep reusable automation here and use `.yml` or `.yaml` consistently within a file.
- `ansible-watcher/` is a standalone Python utility that watches playbook changes and pushes them to Forgejo. Its modules live directly in that directory; tests are under `ansible-watcher/tests/`.
- `checklists/` and top-level Markdown files contain operational procedures and infrastructure notes.
- `docs/superpowers/` records design specifications and implementation plans.
- `it-checklist-expert/` contains the checklist skill, references, and assets.

## Build, Test, and Development Commands

Create an isolated Python environment before working on the watcher:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r ansible-watcher/requirements.txt
```

- `cd ansible-watcher && pytest` runs the watcher test suite.
- `cd ansible-watcher && python daemon.py config.toml` starts the watcher locally.
- `cd ansible-watcher && python setup.py config.toml` initializes its watched repository and Forgejo remote.
- `ansible-playbook --syntax-check ansible/update_ubuntu.yml` validates a playbook without applying it.
- `ansible-playbook -i ansible/hosts ansible/<playbook>.yml --check` previews supported changes. Copy `hosts.example`; do not commit a real inventory.

## Coding Style & Naming Conventions

Use four-space indentation and PEP 8 conventions for Python. Name modules and functions with `snake_case`, classes with `PascalCase`, and tests `test_<behavior>`. Keep functions focused and preserve the current direct-import layout in `ansible-watcher/`. For YAML, use two-space indentation, descriptive task names, and fully qualified Ansible module names when adding new tasks. No formatter or linter is configured, so keep changes consistent with neighboring files.

## Testing Guidelines

Pytest is the test framework. Add or update unit tests for every watcher behavior change; use `tmp_path`, fixtures, and mocks to avoid touching real repositories or Forgejo. Run the full suite from `ansible-watcher/`. No coverage threshold is enforced, but new error paths and configuration options should be tested.

## Commit & Pull Request Guidelines

History follows Conventional Commit prefixes such as `feat:` and `fix:`. Use a short, imperative subject describing one logical change. Pull requests should explain purpose and operational impact, list validation commands, link relevant issues, and call out configuration or service-file changes. Include screenshots only for rendered documentation changes.

## Security & Configuration

Never commit Forgejo tokens, private inventories, or host credentials. Derive local settings from `ansible-watcher/config.toml.example` and `ansible/hosts.example`, and redact addresses or secrets from logs and review artifacts.
