# Two-factor sign-in

Each Incus Control account can require a 6-digit code from an authenticator app
(Google Authenticator, Microsoft Authenticator, 1Password, Bitwarden, Aegis and others)
after the password. It applies wherever that account signs in to Control, including the
Dashboard.

## Turn it on

1. Choose the shield button next to your name (or **Two-factor sign-in** in the command
   palette) and enter your current password.
2. Scan the QR code with your app, or type the key shown beside it.
3. Enter the code the app shows. Two-factor is now on.
4. Save the ten recovery codes that appear. They are shown once; **Copy** or
   **Download .txt** and keep them in a password manager. Each signs you in once if you
   lose your phone.

The setup expires after 15 minutes if you do not finish it.

## Signing in

After your username and password, the sign-in form asks for the code. If you do not have
your phone, choose **Use a recovery code instead**. The Dashboard tells you how many
recovery codes are left; create new ones before they run out.

## Changing it

From the same dialog, with your password and a current code (or a recovery code):

- **New recovery codes** replaces all of them.
- **Turn off** returns to password-only sign-in.

An administrator can reset two-factor for someone else who has lost both their phone and
recovery codes: **Administration → Users → Reset two-factor** (typing the username to
confirm). That user then signs in with the password alone and can set it up again.
Administrators cannot reset their own; turn it off from your own dialog instead.

## Accounts that should not use it

Accounts that services sign in with have no one to type a code. If one has two-factor on,
that service stops working: Deploy, for example, cannot create instances, and the Dashboard's
Deploy page and Administration say that Deploy's Control account has two-factor turned on.
Better still, give each service an API token instead of an account ([API tokens](api-tokens.md)).
Otherwise give each service its own account (Deploy needs the operator role). Leave two-factor off for:
the wall display account (`DISPLAY_USERNAME`), Deploy's Control account
(`DEPLOY_CONTROL_USERNAME`), and any account a script uses.

## How it is stored

- Control keeps it (Incus Control 0.2.0-alpha.67 or later). The authenticator secret is
  encrypted with `BACKUP_SECRET`; without that setting two-factor cannot be turned on.
  Keep `BACKUP_SECRET` unchanged: if it changes, accounts with two-factor cannot sign in
  until an administrator resets them.
- Recovery codes are stored only as SHA-256 hashes.
- Codes follow RFC 6238 (SHA-1, 30 seconds, 6 digits). One step of clock drift either
  way is accepted, and a code cannot be used twice.
- Wrong codes count toward the same sign-in limits as wrong passwords.
