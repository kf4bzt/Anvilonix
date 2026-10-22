# Native profile device and config editing — 2026-10-22

Infrastructure → Resources → a profile → **Edit devices and config**. The form shows the profile's editable devices and advanced config as JSON in Incus's own format; removing an entry deletes it. A change gets a five-minute review bound to the administrator session and connection, the number of instances/profiles using the profile, exact profile-name confirmation, a durable operation ID and per-profile serialization.

Editable: `nic`, `disk`, `gpu` and `proxy` devices except the root disk (`path: /`), and config keys other than CPU/memory, cloud-init and Incus-managed `volatile.`/`image.` keys. CPU and memory stay in **Edit profile resources**. Everything not shown is carried over unchanged, including cloud-init contents, which never reach the browser, the root disk and device types this editor does not know. A new or changed device cannot be a root disk or reuse the name of a hidden device. Required settings are checked (disk pool or source, proxy listen and connect, NIC network or nictype); other device keys are passed through as strings.

Safeguards and limits:
- Immediately before writing, Dashboard re-reads the profile and rejects the operation if its description, config, devices or references changed since review. There is no If-Match header, so another client writing in the same moment can still race. Use the Resource editor for limits when that matters.
- Control's update path replaces the whole device set, so Dashboard sends every device and every preserved value. Control validates again and rejects malformed existing entries (for example config keys with capitals) rather than dropping them.
- Changes affect every instance using the profile; they take effect on next start or hot-plug. Guest behavior is not verified. Uncertain results become needs-attention and are never replayed.

Dashboard calls Control's existing admin-only profile read/update routes; no Control change or new credential. See `lib/profileSettings.js` and `test/profile-settings.test.js`.
