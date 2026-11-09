# Incus Control — Project Overview

> A free, self-hosted web control plane for Incus containers and virtual machines.

**Looking to try it yourself?** See the companion
[Getting Started Checklist](GETTING_STARTED_CHECKLIST.md) for a plain-language,
step-by-step walkthrough.

---

## Purpose

Incus Control is a web panel for managing **Incus** — the open-source technology that runs
Linux containers and virtual machines. If Incus is the engine that actually runs your
virtual servers, Incus Control is the dashboard, steering wheel, and instrument cluster
wrapped around it.

It exists to answer one question with confidence:

> **"Can I trust what my infrastructure is doing right now, and do I know what to do
> next?"**

Many people run Incus from the command line. That works, but as a lab or server fleet
grows it becomes hard to remember every command, hard to see the big picture, and easy to
make a mistake. Incus Control replaces scattered terminal sessions with a single, calm web
page where you can see everything, act safely, and recover when something breaks.

The project is guided by a simple promise, written in its own
[MANIFESTO](MANIFESTO.md): *confidence is the product*. Every feature is designed to
reduce uncertainty rather than merely expose raw power.

---

## What it can do

Incus Control has grown far beyond a simple start/stop button. Its capabilities fall into
these areas.

### Day-to-day instance management

- **See everything at a glance** — a live dashboard shows every container and virtual
  machine across all your servers: what is running, stopped, or unhealthy, plus CPU,
  memory, and disk usage.
- **Full lifecycle control** — create, start, stop, restart, move, and delete instances.
- **Deep instance workspace** — open any instance for a built-in console/terminal, live
  logs (with follow, search, and download), configuration editing with validation,
  network and storage device views, and per-instance metrics.
- **Cloud-init support** — bootstrap new instances with users, SSH keys, packages, and
  hostname settings using guided templates, with no raw YAML memorization required.
- **Bulk actions** — start, stop, restart, snapshot, delete, or migrate many instances at
  once instead of clicking one at a time.

### Infrastructure administration (Proxmox-like depth)

- **Multi-server management** — register and manage many Incus servers from one panel,
  with secure certificate-pinned connections.
- **Storage management** — create storage pools, view capacity, and grow loop-backed
  pools, including per-member sizes on clusters.
- **Network management** — create and manage networks with cluster-aware validation.
- **Profile management** — build reusable configuration profiles so many instances share
  the same settings.
- **Image lifecycle** — browse, launch, and clean up container and VM images.
- **Cluster management** — view cluster members, launch workloads on specific members,
  evacuate and restore members, move instances between members, and even form or grow
  clusters with join tokens.

### Operations, protection, and recovery

- **Scheduled snapshots and backups** — with retention policies so old recovery points do
  not pile up forever.
- **Confidence scoring** — a deterministic "Confidence Engine" scores infrastructure
  across workload state, recovery readiness, host health, storage, networking, and
  resource pressure. Every score is explainable, and every deduction produces a concrete,
  prioritized recommendation.
- **Alerts and notifications** — configurable alert rules for memory pressure, storage
  pressure (pools, cluster members, and individual instances), and more, with a webhook
  for delivering notifications.
- **Update awareness** — the panel checks for newer Incus daemon versions, images, and
  guest OS updates and reports what needs attention.
- **Audit history** — every action is recorded, so you always know who did what and when.

### Intelligence, without the risk (Jarvis)

- **Built-in assistant ("Jarvis")** — multi-provider (Anthropic, OpenAI, Gemini, or local
  Ollama), configured inside the panel. It can explain logs and errors, answer
  natural-language questions about the fleet, and suggest remediation plans.
- **Human-approved actions only** — the assistant never silently changes anything. It
  proposes a structured action with a preview and a rollback note, and a human must
  explicitly approve it before anything runs. Admins can disable individual action types.
- **Explain buttons everywhere** — logs, alerts, confidence factors, audit failures, and
  update notices all have an "Explain" action for instant plain-language context.

### GitOps — infrastructure as code

- **Declarative deployments** — describe instances, profiles, networks, and storage pools
  as YAML files in a Git repository.
- **Drift detection** — a background reconciler compares declared state against live
  servers and proposes any differences through the same human-approval pipeline.
- **In-app file editor** — create, edit, revert, or delete declared YAML files and push
  commits directly to the repo, with validation and a live resource reference panel.
- **Stale-drift alerting** — drift left unapproved too long raises an ordinary alert.

### Monitoring integration

- **Prometheus `/metrics` endpoint** — scrape server reachability, active alerts, backup
  outcomes, confidence scores, and build info into an existing monitoring stack.

---

## How it stays secure

- **Mutual TLS (mTLS)** — the panel connects to every Incus server using client
  certificates and pins each server's certificate fingerprint. A fingerprint mismatch is
  rejected outright, blocking man-in-the-middle attacks.
- **Role-based access control** — three roles (admin, operator, viewer) so family members,
  colleagues, or future you only get the access they need.
- **Fail-closed design** — the app refuses to start without a session secret, and
  destructive operations always show consequences and recovery paths before running.

---

## How the virtualization community benefits

Incus Control is built for homelab enthusiasts, system administrators, small teams, and
anyone running Incus who wants a trustworthy control plane without paying for one.

The broader virtualization community benefits in several concrete ways:

1. **A modern alternative to scattered tooling.** The ecosystem has Portainer for
   containers and Proxmox for VMs, but Incus — which uniquely runs *both* containers and
   VMs — has lacked a first-class, approachable control panel. This project fills that
   gap, combining Portainer-like simplicity with Proxmox-like depth.

2. **It is free and self-hosted.** No licensing tiers, no telemetry, no vendor lock-in.
   The small, container-friendly footprint runs on a spare machine or in a single
   Docker container. Anyone can read the code, audit the security model, and contribute.

3. **Safety as a community standard.** Features like explainable confidence scoring,
   human-in-the-loop AI approval, rollback guidance on every proposed action, and full
   audit attribution model what *responsible* infrastructure tooling should look like.
   Other projects can borrow these patterns.

4. **A lowered barrier to entry.** Newcomers to virtualization get guardrails instead of
   a bare command line: validated forms, clear warnings, guided cloud-init templates, and
   plain-language explanations of problems. More people can run their own infrastructure
   confidently, which is good for the whole self-hosting movement.

5. **Real operational knowledge, encoded.** The roadmap reflects lessons learned from live
   clusters — storage skew silently breaking migrations, cloud-init running only on first
   boot, CPU incompatibilities between cluster members. Encoding that hard-won knowledge
   into the tooling saves the entire community from rediscovering it the hard way.

6. **Open for extension.** A future plugin/extension model means the community can extend
   the panel to new use cases without fragmenting the core.

---

## Where to learn more

- [GETTING_STARTED_CHECKLIST.md](GETTING_STARTED_CHECKLIST.md) — beginner's step-by-step
  setup and first-use checklist.
- [README.md](README.md) — technical overview, local development setup, and security
  architecture.
- [MANIFESTO.md](MANIFESTO.md) — the design philosophy behind every feature.
- [PRODUCT_VISION.md](PRODUCT_VISION.md) — where the project is heading.
- [ROADMAP.md](ROADMAP.md) — a detailed record of everything already delivered.
- **Classic dashboard:** once signed in, the modern unified workspace links to the
  "Classic Dashboard" for the traditional panel layout.
