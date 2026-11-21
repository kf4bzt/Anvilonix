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

## Away from home: Tailscale subnet router

The app needs no change to work away from home. Run [Tailscale](https://tailscale.com) on
one always-on machine at home as a *subnet router*, and on the phone. The phone then
reaches your home network from anywhere, at the **same address** you use at home. That
means one install, one sign-in and the same certificate, and nothing is opened to the
internet: the Dashboard's sign-in and two-factor still apply on top.

A web app can't open a VPN itself; Tailscale for Android and iOS runs as the phone's VPN, and
the installed app uses it like any other app. Use the same address everywhere. The installed
app, its offline page and *Keep me signed in* belong to the exact address you installed
from, so a second address (such as a `*.ts.net` name) means a second install and sign-in.

### 1. Check the name points to your home network

```bash
nslookup dashboard.example.com 1.1.1.1
```

- **A private address (`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`):** carry on. Public DNS
  (Cloudflare) already sends every device to your home address; Tailscale makes that address
  reachable from away.
- **A public address:** the Dashboard is reached through a port forward or a proxy. Point
  the record at the reverse proxy's private address, DNS only (grey cloud in Cloudflare),
  and remove the port forward once Tailscale works. The gateway's certificates come by DNS
  challenge, so they keep renewing without the port forward.

### 2. Run the subnet router at home

On an always-on Linux machine on the home network, such as the Docker host:

```bash
curl -fsSL https://tailscale.com/install.sh | sh
echo 'net.ipv4.ip_forward = 1' | sudo tee /etc/sysctl.d/99-tailscale.conf
sudo sysctl -p /etc/sysctl.d/99-tailscale.conf
sudo tailscale up --advertise-routes=192.168.1.0/24
```

Use your own network's range. Then, in the Tailscale admin console (**Machines** → the
machine → **Edit route settings**), approve the route, and turn off **key expiry** for that
machine so it doesn't drop off the tailnet after 180 days.

Docker's firewall rules can block forwarded traffic on some hosts. If the phone connects to
Tailscale but not to the Dashboard, run the router on another machine (or an Incus
container: `tailscale` needs `/dev/net/tun`, so add `security.nesting=true` and a `tun`
unix-char device), or see Tailscale's subnet router troubleshooting.

### 3. Connect the phone

Install the Tailscale app, sign in with the same account, and turn it on. Open the Dashboard
app: it works as it does at home. Tailscale can stay on all the time, at home too.

Test it on mobile data with Wi-Fi off: the Dashboard should open and sign-in should work.

### 4. Limit who can reach the network (recommended)

By default every device on your tailnet can reach the whole home range. In the admin console
under **Access controls**, replace the default allow-all rule so that only your account
reaches only the reverse proxy's HTTPS port. For example, with the reverse proxy at `192.168.1.10`:

```json
{
  "acls": [
    {"action": "accept", "src": ["you@example.com"], "dst": ["192.168.1.10:443"]}
  ]
}
```

Add more destinations (such as `192.168.1.0/24:*` for your own laptop) as you need them.

### Things to avoid

- **Tailscale Funnel** puts the address on the public internet; it isn't needed here.
- **A second address for the same Dashboard**, as said above.
- **Sharing the subnet router's machine** with other tailnet users unless the access rules
  limit them.

Notifications through a public ntfy server (such as `ntfy.sh`) arrive with Tailscale off.
A self-hosted ntfy server on the home network needs Tailscale on, like the Dashboard.
