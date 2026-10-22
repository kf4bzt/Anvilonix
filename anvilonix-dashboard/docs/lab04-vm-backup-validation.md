# Lab04 disposable VM backup and recovery validation — 2026-10-12

User requested the next backup reliability steps. Clock checks confirmed gradual correction still in progress: k3s-agent-3 system clock deficit declined from 40.621864 seconds at the start to 36.321434 seconds at the end. Chrony selected an NTP source, Leap Normal, K3S active. No clock policy changes, node restarts, or production guest changes were made this round. Precise cross-host wall-clock correlation remains inappropriate until convergence.

## Scope and preflight

Chose a new stopped disposable VM rather than starting a live GitLab/K3S export while evaluating the VM path. Cached image rocky9-k3s-base fingerprint 0c6cb2c2b828126e6d9534aea3d1864288fb6165d8d6000aa1b85b8193b6afc9, compressed size 1,160,918,929 bytes. VM anvilonix-lab04-vm-check: 1 CPU, 1 GiB memory, 40 GiB local-btrfs root, incus-lab04, start=false. Never booted either original or recovered VM, avoiding any network or application identity collision in the captured image.

A first create preflight rejected unavailable/unpaired host rate evidence before submission; a later paired collector sample passed. Initial conservative 60 GiB destination capacity check deferred; exact available space was 55.536 GiB. For this known 40 GiB-root VM with no snapshot history, reviewed the actual bound and retained over 15 GiB destination reserve before proceeding. No storage was resized, no production backups pruned. Incus async cached-image creation completed successfully; no duplicate creation was submitted.

Verified lab04 staging directly through its member API as data/anvilonix-backup-staging-lab04. Volume-state query via cluster API plus target returned 404; direct member API succeeded. No volume was recreated. Its usage report contained total=0 without used bytes; no volume usage growth proof is claimed for this test. This does not change the previously verified API binding.

## Export and pressure

Exactly one local-only backup request, guarded by persisted request-attempt marker:

- Run: 56ee6066-026d-4344-8f3b-aa7a11590029
- Native request job: f1707049-a059-4086-b364-ae13c4e4dc54
- Archive: backup-20261012-182748
- Size: 1,162,170,832 bytes (about 1.08 GiB)
- Success, Backups wall-clock duration 97.945 seconds; clock slew was active, so not a precise performance benchmark.
- Seven per-run diagnostic samples, zero unavailable samples, zero pressure warnings.
- Per-run maxima CPU 24.62%, I/O wait 5.28%, I/O PSI avg10 8.76%; minimum collector MemAvailable 89.43 GiB.
- Separate more frequent observer: 19 connected samples, maximum CPU 29.77%, I/O wait 9.30%, I/O PSI avg10 12.00%, minimum MemAvailable 89.40 GiB. Observer caught a brief advisory I/O pressure threshold crossing missed by the coarser per-run sampling. Do not interpret zero per-run warnings as zero transient pressure.

No observed lockup. Verified archive size matched the run and bounded metadata identified virtual-machine, local-btrfs, Btrfs. Individual export CPU/memory are not capped by this result. Test disk capacity was moderate, actual exported data approximately 1 GiB, so this is not a large-data stress test.

## Recovery

Preview and applied recovery into distinct name anvilonix-lab04-vm-recovery-check, pinned to lab04/local-btrfs with fresh identity and stopped state. First recovery helper login connection timed out before any request; retry reached preview and submitted one apply. Request marker prevents blind duplicate apply.

Recovery job 644c2093-4bae-4606-8878-f8b72512bcee succeeded. Verified separate UUID, virtual-machine type, Stopped, correct host, and original UUID/state unchanged. This establishes export/import and structural identity checks only. No guest boot, filesystem checksum, or application-consistency validation was performed.

Removed UUID-verified stopped recovered copy, the sole test archive after metadata/size checks, and original stopped test VM. Run and recovery audit retained. Final inventory 16 production instances, 11 production archives; no active/queued export or blocked lease. All six K3S nodes Ready. Production recovery points and schedules unchanged.

## Next work

Check chronyc tracking until remaining System time offset is small before precise cross-host correlation. Current 36-second remaining correction can take about another hour at the configured 1% maximum slew. Audit other nodes' NTP separately if desired; they were not changed. Then choose one moderate live VM backup with explicit snapshot/data-volume scope, reserve checks and host telemetry. Keep serialized export and cooldown. Large K3S/large-snapshot exports remain unvalidated; do not auto-repair the seven broken schedules as a side effect.

Evidence: /tmp/anvilonix-lab04-vm-test-{ownership,diagnostics,samples}.json, /tmp/anvilonix-lab04-vm-test-monitor.log; helpers /tmp/anvilonix-lab04-vm-test.mjs and /tmp/anvilonix-lab04-vm-recovery.mjs. No active test/polling processes remain. Helpers are operational artifacts, not blind replay instructions.
