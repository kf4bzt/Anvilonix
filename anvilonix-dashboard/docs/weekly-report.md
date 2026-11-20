# Weekly lab report

**Administration → Weekly report** sends one short message to your Notifications
destination (ntfy, Slack, Discord or a webhook) on a chosen day and time, for example every
Monday at 08:00. It covers the last 7 days:

- **Uptime:** services below 100%, worst first, with outages and time down (outages during
  a maintenance window are left out), and how many others were at 100%.
- **Alerts:** how many were raised (and how many were critical), and how many are active.
- **Capacity:** storage pools and root disks forecast to fill within 30 days.
- **Right-sizing:** how many suggestions, with the first two.
- **Backups:** how many mapped instances have a stored backup, which have none, and failed
  runs this week.
- **Updates:** how each scheduled update that ran this week ended.

A source that could not be read is named as unavailable rather than left out. The report
is sent as **info**, or as a **warning** when something needs attention (a service under
99%, an active critical alert, a disk or pool forecast to fill within 7 days, a missing or
failed backup, or a scheduled update that failed, was skipped or was missed). A destination
whose minimum severity is "warnings and critical" therefore only receives weeks that need
attention. Messages are kept under 1000 characters.

**Preview** shows the report without sending it; **Send now** sends it at once. The panel
shows when it was last sent and whether the destination accepted it.

## Set up

The report is sent through Incus Control with the operator API token saved under
**Host access → Scheduled updates**; save one there first. Times are in your browser's time
zone. A report more than six hours late (the Dashboard was not running) waits for the next
week. Needs Incus Control 0.2.0-alpha.70.
