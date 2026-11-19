# Guided first run

When an administrator signs in and Incus Control has no Incus connection yet, the
overview becomes **Set up Anvilonix**. It does not appear while Control is unreachable
(an outage is not a fresh install), to read-only roles, or once any connection exists.

## Steps

1. **Trust Incus Control on your Incus server.** The page reads Control's client
   certificate (`GET /api/workspace/client-certificate`, administrators only; Control
   serves the public certificate from `incus.clientCertPath` and never the key). It shows
   one copyable block that writes the certificate with a quoted heredoc and runs
   `incus config trust add-certificate anvilonix-control.crt --name anvilonix-control`,
   plus a **Download certificate** button, the SHA-256 fingerprint and its expiry. A
   cluster trusts it on every member.
2. **Connect the server.** Commands to make Incus listen on the network and to read its
   own fingerprint (`incus info | grep certificate_fingerprint`), then the existing
   **Connect Incus** form. The fingerprint is entered by hand: nothing is trusted on first
   use.
3. **Check the connection.** Connection Doctor, per connection, once one exists.
4. **Optional apps.** Backups, Monitoring, Deploy and Hosts, each shown as Connected,
   Unavailable (linked but not answering) or Not added, with the `./init.sh` profile that
   adds it.
5. **Next steps.** Declare services, review backup coverage, run a first restore drill
   and check N-1 readiness.

After the first connection, steps 3–5 stay on the overview as **Finish setting up**
until dismissed. Dismissal is remembered in that browser only; **Administration →
Getting started** brings it back.

## Tests

- `test/first-run-ui.test.js`: when the page shows, commands, escaping, dismissal.
- `test/control-ports.test.js`: the certificate route is admin-only and rejects anything
  that is not a certificate.
- `browser-tests/first-run.spec.mjs`: the whole flow at 1440 and 390 px, and that an
  existing install never sees it.
