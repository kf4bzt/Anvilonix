# K3S time synchronization follow-up — 2026-10-12

The user requested the next backup reliability steps. The previously configured worker k3s-agent-3 was still slewing, approximately 29.56 seconds slow at initial check. Both affected Incus host collectors were connected with low current pressure. No new backup was dispatched in this round.

## Assessment

Cloudflared VM on lab03: UUID e57754bc-4f60-482e-ac8a-9b7c67a7795b, 32 GiB root, one NIC, no attached custom data volume. Three preexisting stateless snapshots: baseline-cloudflare-091826, baseline-cloudflare-091826-01, snap0. Default backup includes snapshot history. Actual total export size was not established; a conservative full-disk-plus-history bound can exceed the approximately 55 GiB durable destination headroom. Do not infer archive size from its small reported current root allocation. No snapshot was deleted or excluded, and no backup scope changed.

Read-only guest audit of all six K3S VMs found chrony missing and NTP disabled on the other five nodes. k3s-server-2, hosted on lab02, was approximately 45 seconds behind the other control-plane VMs. This is a cluster reliability gap; it is not evidence that clock drift caused the earlier backup lockups.

## Applied correction

Installed distribution chrony 4.8-1.el9 and enabled chronyd on k3s-agent-1, k3s-agent-2, k3s-server-2, k3s-server-1, k3s-server-3, sequentially. Verified each VM name, UUID, Running state and virtual-machine type before guest execution. Previously configured agent-3 retained its configuration.

Runtime mask prevented chronyd starting during package installation. Saved stock /etc/chrony.conf privately at /var/backups/anvilonix-chrony-20261012/chrony.conf.package-default on each newly configured node. Removed makestep/initstepslew, retained distribution NTP sources, set maxslewrate 10000 and leapsecmode slew, validated configuration with chronyd -p, then unmasked/enabled/started chronyd. Startup verified both time service and appropriate K3S service active. No manual clock set, makestep, K3S/etcd restart, VM restart, node drain or reboot was performed. The package preset warning that the unit was runtime-masked was expected; final enable/start succeeded.

Kubernetes API /readyz passed during control-plane changes; all six nodes Ready afterward. Guest commands completed successfully on all five nodes. No app image, backup setting, durable backup, or schedule change in this round.

## Final measured state

Every node selected an NTP source, Leap status Normal, active chronyd, maxslewrate 10000, and no active makestep/initstepslew directive. These observations show time service operation, not full convergence of the actual system clock.

| Node | Remaining system clock error at final audit |
| --- | --- |
| k3s-agent-1 | 1.703 seconds fast |
| k3s-agent-2 | 0.449 seconds fast |
| k3s-agent-3 | 27.316 seconds slow |
| k3s-server-1 | 0.916 seconds fast |
| k3s-server-2 | 44.090 seconds slow |
| k3s-server-3 | 0.269 seconds slow |

At the configured maximum 1% slew, correcting 44 seconds takes roughly another 74 minutes at full rate, potentially longer. Do not force an abrupt step to shorten that wait on active K3S/etcd. Recheck chronyc tracking System time and Skew before precise cross-host log correlation. No scheduled follow-up was created.

## Rollback and limits

Stopping/disabling the newly installed chronyd service stops further correction but does not undo elapsed correction. Do not restore and start package-default config on active workloads without reviewing its makestep directive. Original state on these five nodes was no chrony package/config. Keep the saved defaults. No rollback executed.

Clock convergence and live VM/large-data backup validation remain pending. The completed disposable VM export/import test did not prove guest boot or application consistency. Retain serialized exports/cooldown and avoid automatically repairing missing-source schedules. Next live VM choice must account for snapshots and attached data volumes plus destination reserve.

Evidence: /tmp/anvilonix-k3s-clock-final.jsonl; read-only audit /tmp/anvilonix-k3s-clock-audit.mjs; guarded enrollment /tmp/anvilonix-k3s-clock-enroll.mjs; cloudflared assessment helper /tmp/anvilonix-cloudflared-preflight.mjs. These helpers should not be blindly replayed; enrollment intentionally rejects already-installed chrony/configuration. No polling processes remain.
