# Homelab

This repository holds the Anvilonix suite and the rest of the homelab automation around it.

Anvilonix is a self-hosted operations suite for [Incus](https://linuxcontainers.org/incus/). The public overview is [site.timsseclab.com](https://site.timsseclab.com). The design promise is [incus-control/MANIFESTO.md](incus-control/MANIFESTO.md): confidence is the product.

## The suite

Incus Control is the backend. It is the only holder of Incus credentials, and it has no web UI. The Dashboard at `/workspace/` is the interface. Deploy, Monitoring, and Backups reach Incus only through Control. They still keep their own accounts when opened directly.

| Directory | Role |
|---|---|
| [anvilonix-site](anvilonix-site/README.md) | The public overview page |
| [incus-control](incus-control/README.md) | Credentials, accounts, audit, and every Incus action |
| [anvilonix-dashboard](anvilonix-dashboard/README.md) | The interface |
| [anvilonix-deploy](anvilonix-deploy/README.md) | Templates, through Control |
| [anvilonix-monitoring](anvilonix-monitoring/README.md) | Read-only fleet view |
| [anvilonix-backups](anvilonix-backups/README.md) | Snapshots, schedules, and off-site copies |
| [anvilonix-hosts](anvilonix-hosts/README.md) | Optional. SSH and fixed playbooks for OS and Incus updates |
| [anvilonix-gateway](anvilonix-gateway/README.md) | Optional HTTPS front door. Any other reverse proxy works instead |

One install for the suite is [deploy/anvilonix](deploy/anvilonix/README.md). Release an app by bumping its version and its Compose pin, then pushing an `<app>-v<version>` tag.

CI runs on GitLab at `gitlab.timsseclab.com/kf4bzt/homelab`, not on GitHub. A branch or tag pushed only to the GitHub mirror produces no pipeline, so push it to GitLab to run one:

```bash
git push https://gitlab.timsseclab.com/kf4bzt/homelab.git <branch>
```

## Also in this repo

`ansible/`, `ansible-incus/`, and `ansible-watcher/` are homelab automation. `checklists/` and `docs/` are operational notes. They are not part of the Anvilonix suite.
