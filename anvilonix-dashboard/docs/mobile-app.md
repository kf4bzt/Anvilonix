# Install the Dashboard as an app

The Dashboard can be installed on a phone, tablet or computer. It then opens from the home
screen or app list in its own full-screen window, with the Anvilonix icon.

- **Android (Chrome), and Chrome or Edge on a computer:** the browser's *Install* or *Add to
  Home screen* option, or the **+** (Install the app) button next to your name in the
  Dashboard, which appears when the browser offers installation.
- **iPhone and iPad (Safari):** Share → *Add to Home Screen*.

Installation needs the Dashboard on HTTPS (as through your reverse proxy); browsers allow
it on `localhost` too.

## Staying signed in

Tick **Keep me signed in on this device for 7 days** when signing in. That sign-in then
survives closing the app and Dashboard restarts and updates, for 7 days (Incus Control's
own session lasts that long). It is stored encrypted in the Dashboard's data folder
(`remembered-sessions.json`). Every request is still checked with Incus Control, so a user
who is demoted or deleted is signed out at once, and **Sign out** forgets it. Without the
box, a sign-in lasts 8 hours and ends when the Dashboard restarts.

## Offline

The app shows its pages and data live from your lab; nothing is cached, so it never shows
an out-of-date health state. Without a connection it shows a short "You're offline" page
with **Try again**. Pair it with ntfy notifications (Monitoring → Alert rules →
Notifications) to hear about problems while the app is closed.
