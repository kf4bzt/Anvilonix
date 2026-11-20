# Scheduled updates

**Host access → Scheduled updates** runs the rolling OS update on a schedule, for example
every Sunday at 03:00, without anyone signed in. Each run does what you would do by hand:

1. **Scan** the connection's hosts through Anvilonix Hosts.
2. **Review**, with the same checks as the Updates panel: every member online and set up,
   room to evacuate each member, Ceph healthy, and skipping the member Anvilonix Hosts runs
   on. If the review finds a problem, nothing is changed and a warning is sent.
3. **Skip** when no host has pending packages or needs a reboot.
4. **Open a maintenance window** for the connection (one hour per host plus 30 minutes,
   ended early when the run finishes), so evacuations and reboots page nobody.
5. **Run** the rolling update, one host at a time (Anvilonix Hosts), and wait for it.
6. **Report** to the Notifications destination: info when it succeeded, critical when it
   failed (a host that failed stays evacuated; check it in Host access).

Each schedule shows its next run and how the last one went (updated, up to date, skipped
with the reason, failed, or missed). **Run now** runs a schedule immediately, through the
same steps. The checkbox pauses a schedule.

## Set up

1. **Administration → API tokens**: create a token with the **operator** role, for example
   `Scheduled updates`.
2. **Host access → Scheduled updates**: paste it under *Operator API token* and save. The
   Dashboard checks it with Incus Control and stores it encrypted with its session secret.
3. Add a schedule: a name, the connection, the days and the time. Times are in your
   browser's time zone, which is saved with the schedule (daylight saving is handled).

## Details

- One scheduled update runs at a time. A run more than an hour late (the Dashboard was not
  running at the time) is recorded as missed and waits for the next one.
- Runs show in Anvilonix Hosts as started by `scheduler`; the maintenance window is created
  by the token's name in Incus Control.
- Needs Incus Control 0.2.0-alpha.70 (for the report), Anvilonix Hosts with every member set
  up, and a Dashboard data folder. Incus upgrades are not scheduled; run those by hand.
