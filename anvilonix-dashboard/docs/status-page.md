# Service uptime and the status page

## Services (Monitoring page)

For each service check Anvilonix Monitoring runs (`SERVICE_CHECKS_JSON`), the Monitoring
page shows its state, uptime over 24 hours, 7 days and 30 days, the latest and 24-hour
average response time, and the last five incidents. **History** opens uptime and
response-time charts for 1 hour to 30 days.

Uptime is the share of checks that passed (every check counts, so one failed check in an
hour of 15-second checks is 99.6%). An incident starts when a service is down (two failed
checks in a row) and ends when it recovers. Monitoring keeps incidents for 90 days in
`incidents.json` beside `history.json`. Needs Anvilonix Monitoring 0.5.0 or later.

## The status page

**Administration → Status page → Create link** makes a read-only page anyone with the
link can open without signing in, on a phone or another screen. It shows:

- an overall line (all operational, some checks failing, partial or major outage);
- each service's state and uptime over 24 hours, 7 days and 30 days;
- incidents from the last 30 days.

It never shows check addresses, error text or response times. The page refreshes every
minute and follows the viewer's light or dark setting. The lab name (Administration →
Workspace) is its title.

There is one link at a time. **Replace link** makes a new one and the old one stops
working; **Turn off** stops it entirely.

### Security

- The key is the part of the link after `#`. The browser sends it in a header, so it does
  not appear in server logs or request URLs.
- Only a SHA-256 hash of the key is stored (`status-page.json` in the Dashboard's data
  folder).
- Wrong keys count toward the same limit as failed sign-ins (8 in 15 minutes per
  address). A page whose link was replaced or turned off stops refreshing, so an old tab
  does not lock out sign-ins from the same network.
- Responses are cached for 30 seconds, so a busy page does not load Monitoring.
- The page is marked `noindex`.
