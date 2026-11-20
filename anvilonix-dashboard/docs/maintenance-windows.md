# Maintenance windows

Schedule planned work so it does not page you or count as downtime. **Monitoring →
Maintenance**: choose what it covers, when it starts (empty: now), how long it lasts and
an optional reason, then **Schedule maintenance**.

| Covers | Effect on alerts |
|---|---|
| Whole lab | No alerts are sent |
| A server | Alerts for that Incus connection and its instances |
| An instance | Alerts for that instance (stopped, disk, sustained CPU or memory, disk forecast) |
| A service check | Monitoring's down and recovered alerts for that service |

While a window is active:

- alerts it covers are not sent to the Notifications destination; they still appear under
  Active alerts, marked **Maintenance**;
- failed checks of a covered service (or any service, for the whole lab) do not count
  toward uptime, and an outage that starts during it is recorded as planned;
- the shared status page shows the maintenance, with times but never the reason;
- a banner across the Dashboard says what is under maintenance and until when, and the
  instance overview notes it.

Windows end by themselves (at most 7 days). **End now** stops one early; a scheduled one
that has not started can be deleted. Ended windows are listed for 30 days. Anyone signed in
can see windows; administrators schedule and end them.

Needs Incus Control 0.2.0-alpha.69 and, for uptime and the status page, Anvilonix
Monitoring 0.6.0.
