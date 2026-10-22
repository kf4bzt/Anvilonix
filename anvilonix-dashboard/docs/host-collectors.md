# Host collector integration — 2026-10-12

Dashboard 0.13.0. Extends the existing Anvilonix Monitoring Python agent; no second daemon, Incus socket, Docker socket, shell execution endpoint or privileged runtime access. CPU ticks, Linux MemAvailable, PSI some avg10, whole-block-device /proc/diskstats counters and explicitly configured filesystems are read only. Partition/loop/ram/zram/nbd entries are excluded; at most 32 block devices are returned. Logical/physical disk layers can overlap and must not be summed.

The TLS installer runs under sudo only to install files, create a dedicated system account and enable the service. Runtime limits: unprivileged user, 5% CPU, 64 MiB RAM, 16 tasks; existing systemd hardening preserved. Hostname and existing-config checks prevent applying the wrong bundle or overwriting another collector. Each private bundle contains its own certificate, key and metrics-only token; keep bundles private and outside Git. Installation remains a manual step because existing SSH keys are rejected. No host service was installed during this release.

Backups registrations are in ANVILONIX_HOST_COLLECTORS, a private Kubernetes Secret JSON array keyed by sourceId + Incus member name, with HTTPS URL, SHA256 certificate pin and per-host token. Monitoring uses HOST_AGENTS_JSON with exact node IDs, hostname, certificate pin and tokenEnv. Older Monitoring HOST_AGENTS_FILE/HTTP configuration remains supported. New entries are pinned HTTPS. Peer certificate validity and fingerprint are checked before sending the bearer token; redirects are not followed and each probe is bounded to 3 seconds/256 KiB. The returned short hostname must match the registered member. Secrets stay server-side.

Protection > Backup safeguards > Check host collectors performs an authenticated read-only probe without creating a backup or persisting fake timeline evidence. First CPU/disk rate samples are unavailable. Refresh after 15 seconds for a pair; gaps over 120 seconds, reboots, device changes and counter resets invalidate deltas. Unreachable or uninstalled agents show unavailable. Incus memory/load sampling continues independently.

New backup timelines add CPU percent excluding I/O wait, I/O wait percent, Linux available memory, CPU/memory/I/O PSI some avg10, per-device read/write await milliseconds, disk busy percent and in-flight I/O. Await is mean completed read/write time over the sampled interval; no completed operations means unavailable, not zero. Disk busy time is not a capacity/saturation guarantee for concurrent devices. CPU >90%, memory PSI >10%, or I/O PSI >10% flags advisory diagnostic pressure; no automatic cancellation or policy change. Only export and local download are sampled. Details remain bounded by existing per-run sample/history retention.

Native Monitoring node details expose the same agent's additional measurements. No runtime agents are deployed in Kubernetes; the three existing apps only consume private metrics endpoints.

Validation: 276 Backups tests + 61 Dashboard tests + 4 Monitoring tests + 8 Python agent tests passed (349 total). Tests include TLS/token rejection on the actual Python endpoint, pre-auth pin mismatch (no HTTP request sent), rate resets, identity isolation, CPU/PSI/disk evidence, and read-only readiness access. The interactive SSH installer was checked with network commands stubbed and has not been executed on lab hosts. No backup or workload was started, removed, or modified. Existing missing-source schedules are unchanged.

Private workstation installer: ~/.local/share/anvilonix-host-collectors/20261012/install-hosts.sh. Run it interactively as the normal workstation user; scp/SSH and sudo prompt on the terminal. It transfers only the host-specific bundle, installs one host at a time, and removes remote temporary copies after success. Host unit/token config is never overwritten automatically. Disable with systemctl disable --now anvilonix-host-agent if rollback is needed; retain private config until connectivity is verified.

Kernel metric references:
- https://docs.kernel.org/admin-guide/iostats.html
- https://docs.kernel.org/accounting/psi.html

Release images host-collectors-20261012-r1:
- backups: sha256:5a96fe35535ba9983cf81172504904595071f33d1b4610e02ec4ae8e99d0c400
- dashboard: sha256:7def94c5daca55aec23102b836bea530ae928ee00c6fb4fcb0e06dd867b33284
- monitoring: sha256:0e6b7b571be25ccf2042cf9a8e732b192a2af988c0e48dd3c00a126bc28132a1

Rollback: Backups backup-diagnostics-20261012-r1 sha256:3bfe1a6a09d9b027d6eaafefbfbd8f062b48a1ed29bed6b91764dfe1d5880ddb; Dashboard backup-diagnostics-20261012-r1 sha256:f8b441c952b7ae2f4d1388a9d387ccdae32ca28a204cbfb545638ee568fbe5d1. Preserve existing Argo/SSO patches, volumes and unresolved export leases. Before restarting or rolling back, inspect active/queued backups and recovery jobs. Monitoring's previous Argo settings are preserved in the private release snapshot /tmp/anvilonix-collector-monitoring-argocd-before.json.

## Existing collector upgrade

The lab03 inspection found an active collector with different agent/config/unit files and no TLS certificate pair. The private workstation installer now accepts `--upgrade-lab03`. This passes `--upgrade-existing` only to lab03; lab04 retains the default existing-configuration guard. The host installer validates hostname, known service layout and unprivileged identity, refuses managed-file symlinks, and saves previous managed files to a root-only `/var/backups/anvilonix-host-agent.*/previous.tar` before stopping the collector. It preserves bundle tokens/certificate pins already registered in Kubernetes. A bounded authenticated local TLS check must pass after restart; failure restores previous files and restarts the prior service if it was active. Backup archives contain private credentials and must remain root-only. This replaces the old collector enrollment/configuration on lab03; only this collector service restarts.

Validation: isolated filesystem tests passed for default refusal, successful upgrade, rollback after endpoint failure, wrong hostname, and unrelated service refusal. Host upgrade execution and connectivity still await the user running the interactive installer.
