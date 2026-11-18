# Incus Control — Getting Started Checklist

> A plain-language, step-by-step guide for someone who has never used Incus Control
> before. No prior virtualization experience is assumed.

**Want to know what the project is and why it matters first?** See the companion
[Project Overview](PROJECT_OVERVIEW.md).

---

## Before you begin — what you need

- [ ] **One Linux computer to run Incus.** A spare PC, a small server, or a virtual
      machine works. Ubuntu 22.04 or newer is the easiest starting point.
- [ ] **One place to run the panel.** It can be the same computer, or any other machine
      (even a Raspberry Pi). The panel is just a web app.
- [ ] **About 30 minutes** and a web browser.

> **Plain-language note:** Incus is the *engine* that runs containers and virtual
> machines. Incus Control is the *dashboard* you point at that engine. You install them
> separately, then tell the dashboard where the engine lives.

---

## Step 1 — Install Incus (the engine)

- [ ] Open a terminal on your Linux computer and install Incus using the official
      instructions from **linuxcontainers.org** (search for "Incus install"). On Ubuntu
      this is typically one command: `sudo snap install incus`.
- [ ] Initialize it with `sudo incus admin init`. Answer the questions — choosing the
      defaults is perfectly fine for a first setup. This prepares storage and networking
      so you can run workloads.

**What just happened:** your computer can now run containers and VMs. Right now you would
control them by typing commands — the next steps change that.

---

## Step 2 — Allow secure connections from the panel

On the Incus computer, run these commands one at a time:

- [ ] `incus config set core.https_address :8443` — opens the door the panel will use.
- [ ] Generate a client certificate (this is like creating a key card):
      `openssl req -x509 -newkey rsa:4096 -nodes -days 3650 -keyout client.key -out client.crt -subj "/CN=incus-control"`
- [ ] Hand the key card to Incus: `incus config trust add-certificate client.crt`
- [ ] Write down the server's fingerprint — this is its identity card:
      `incus config trust list`

> **Keep it safe:** `client.key` and `client.crt` are secret keys. Do not share them or
> commit them anywhere public.

---

## Step 3 — Install the panel (Incus Control)

The easiest route is Docker. On the machine where you want the panel:

- [ ] Install Docker and Docker Compose if you do not have them.
- [ ] Get the project's code (from its repository) into a folder on that machine.
- [ ] Copy the provided `docker-compose.yml` and environment template into place.
- [ ] Create a `.env` file with a session secret. (The panel refuses to start without one
      — that is a safety feature.) A long random string is fine.
- [ ] Put your `client.crt` and `client.key` from Step 2 into the panel's `data/tls`
      folder.
- [ ] Start it: `docker compose up -d`

**Plain-language note:** this starts the dashboard as a service that runs quietly in the
background, like any other app on your machine.

---

## Step 4 — Create your admin account

> **Where the interface lives:** Incus Control runs as the backend. You use it through the
> **Anvilonix Dashboard** (`anvilonix-dashboard/`, port `8083` by default). Control's own
> web page only says where the Dashboard is, unless you set `CONTROL_UI=enabled` (the old
> interface, kept for one more release).

- [ ] Install the Anvilonix Dashboard next to Control (see its README) and point its
      `INCUS_CONTROL_URL` at Control.
- [ ] In your browser, open `http://<the Dashboard machine's address>:8083`.
- [ ] On first run, the Dashboard offers to create the initial **admin** user with the
      one-time setup token Control printed in its log (or run `npm run init` in
      Control if running from source). Choose a strong password.

**What just happened:** you now have a login. From here on, everything happens in your
browser.

---

## Step 5 — Register your Incus server in the panel

- [ ] Sign in to the Dashboard as admin.
- [ ] Open **Infrastructure** and choose **Connect Incus**. Give the server a friendly name.
- [ ] Enter the server's address (its IP or hostname, port `8443`).
- [ ] Paste the **fingerprint** you wrote down in Step 2. This is what makes the
      connection tamper-proof — the panel verifies the server's identity before talking
      to it.

**Success check:** the server should now appear as *online* on the dashboard.

---

## Step 6 — Get comfortable (safe things to try first)

These are all in the Dashboard; the page names below match its sidebar and instance
drawer.

None of these change anything permanently, so explore freely:

- [ ] **Look at the Dashboard** — it answers "How is my infrastructure?" Read the
      confidence score and any recommendations; click "Explain" wherever you see it.
- [ ] **Browse Images** — this shows what you *could* deploy.
- [ ] **Open a server's Storage and Network pages** — see where data lives and how things
      are connected.
- [ ] **Create one tiny container** from a lightweight image (e.g. Alpine Linux). Watch it
      appear in the instance list.
- [ ] **Open the instance** — try its built-in console, look at its logs, and check its
      metrics. This is the "instance workspace."
- [ ] **Take a snapshot** of that instance. A snapshot is a restore point — like a
      save-game. Then try restoring it. Now you know you can always get back.

---

## Step 7 — Set up protection (do this before you rely on it)

- [ ] **Configure scheduled snapshots/backups** with a retention policy, so recovery
      points are made automatically and old ones are cleaned up.
- [ ] **Review the alert rules** — memory pressure, storage pressure, and similar
      warnings. Set up the notification webhook if you use one (email gateways, Discord,
      etc.).
- [ ] **Check the Recovery and Confidence views** — they tell you plainly whether backups
      are healthy and what needs attention.

---

## Step 8 — Grow at your own pace

When you are ready for more, the panel supports (all optional):

- [ ] **Adding more servers** and viewing them together in a multi-server overview.
- [ ] **Forming or joining clusters** — the panel can mint join tokens, manage members,
      evacuate, and migrate workloads.
- [ ] **Deployment templates** — save a working instance setup and reuse it.
- [ ] **Jarvis, the assistant** — configure a provider (even a local Ollama model) in the
      settings, then use "Explain" buttons and chat to understand logs and alerts. Turn
      on action proposals only when you are comfortable; every action still requires your
      explicit approval and shows a rollback note.
- [ ] **GitOps** — once instances multiply, describe them as YAML in a Git repository and
      let the panel flag any drift for your approval.
- [ ] **Prometheus metrics** — point existing monitoring at the panel's `/metrics`
      endpoint.

---

## Everyday use, in one sentence

Sign in → read the dashboard → deal with whatever the panel recommends → deploy and
operate your workloads → let scheduled protection run in the background. The panel's job
is to make sure you are never surprised.

---

## Troubleshooting quick reference

| Problem | Likely cause | What to try |
|---|---|---|
| Panel will not start | No session secret | Set a long random value in `.env` |
| Server shows as offline | Incus not listening, or wrong address | Re-run the `core.https_address` command; check port `8443` |
| "Certificate fingerprint mismatch" | Wrong fingerprint or server certificate changed | Re-read the fingerprint with `incus config trust list` and paste it again |
| Login fails after setup | Wrong username or password | Re-run the init/setup step to reset the admin account |
| Container will not start | Storage or network not initialized | Run `sudo incus admin init` again |

---

## Where to learn more

- [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md) — what the project is, what it can do, and
  why it matters.
- [README.md](README.md) — technical setup, development, and security architecture.
- [ROADMAP.md](ROADMAP.md) — the full feature history.
