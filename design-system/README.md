# Anvilonix shared palette

`anvilonix-palette.css` is the canonical Bioluminescent Deep-Space & Electric Neon
palette. Incus Control, Backups, Deploy, Monitoring, Dashboard (classic and unified
workspace), and the project site load identical copies from their own public
asset directories. Gateway and Gateway Access are backend services with no UI.
Ansible Control Panel and Homepage Bookmarks keep their separate branding.

| Role | Color |
| --- | --- |
| Canvas | `#060913` |
| Cards and modals | `#0E1528` |
| Inputs and hover surfaces | `#17223F` |
| Borders | `#23335C` |
| Primary controls | `#00F0FF` |
| AI and intelligence | `#A855F7` → `#EC4899` |
| Metrics and confidence | `#3B82F6` |
| Healthy / running / completed | `#00E676` |
| Warning / attention | `#FFAB00` |
| Error / destructive | `#FF1744` |

Existing app variables alias the shared `--anvilonix-*` tokens, keeping component
layouts and behavior local. Status badges use a 15% background tint and full-color
text. Selected action and running-state glows use 12px at 25% opacity. Intelligence
tokens remain available for actual AI features rather than generic manual actions.

After editing the canonical palette, run from the repository root:

```bash
python3 deploy/ci/sync-anvilonix-palette.py
python3 deploy/ci/sync-anvilonix-palette.py --check
```

Commit the source and generated copies together. GitLab checks synchronization
before image builds. Independent app images include their own assets; no app
fetches its theme from another service or a CDN. Monitoring explicitly allows the
palette asset through its existing authenticated static-file handler.

A pipeline builds images; running applications must also pull the updated image
tag. Default-branch builds publish `edge`, while fixed release tags stay pinned
until a corresponding release is published. See `deploy/docker/README.md`.

The shared `build-info.cjs` helper records public image identity and the palette SHA-256 during Docker builds. Synchronize copies with `node deploy/ci/sync-build-info.mjs` (or verify with `--check`). Generated metadata does not contain runtime configuration or credentials. See [App releases](../anvilonix-dashboard/docs/app-releases.md).
