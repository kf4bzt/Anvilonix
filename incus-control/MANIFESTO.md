# Incus Control Manifesto

## Our Mission

> Empower system administrators to manage infrastructure with confidence by making complex operations intuitive, safe, and recoverable.

Incus Control is not a wrapper around the Incus API. It is an infrastructure operations platform. Every design decision should reduce uncertainty, improve situational awareness, and help administrators make better decisions.

## Our North Star

> Infrastructure management should feel calm, understandable, and trustworthy.

## Core Principles

### 1. Confidence over complexity
Power should never require unnecessary complexity. Advanced capabilities should feel approachable without sacrificing control.

### 2. Every workspace has one purpose
Each surface answers one operational question. Those surfaces live in the Anvilonix Dashboard. Incus Control has no web UI of its own: it is the backend, and it holds the credentials, the accounts, and the audit trail.

- Fleet — How is the infrastructure?
- Instances — What is running?
- Deploy — What can be stood up?
- Networks, storage, and profiles — How is it connected, and where does data live?
- Monitoring — Is it healthy right now?
- Recovery — Can it be restored?
- Hosts — Does the machine under Incus need an update?

### 3. Every object suggests the next action
Images launch workloads. Recovery points restore workloads. Storage pools expand. Profiles apply to workloads. The next logical action should be visible and contextual.

### 4. Explain before executing
Administrators should understand what will happen, why it matters, and how to recover before an operation begins.

### 5. Safety is never hidden
Protection is part of every workflow. Destructive actions must make consequences and recovery paths obvious.

### 6. Surface priorities, not noise
The interface elevates problems, recommendations, trends, and opportunities. Routine detail belongs in focused workspaces.

### 7. Reduce context switching
Administrators should remain focused on one responsibility at a time. Workspaces contain the information and actions needed for that responsibility.

### 8. Relationships matter
Workloads, images, storage, networks, profiles, hosts, and recovery are connected. The interface should reveal those dependencies.

### 9. Recoverability builds trust
Administrators can move faster when they know there is a safe place to return to. Recovery is a workflow, not an afterthought.

### 10. Intelligence assists; it never replaces
Automation and AI may recommend, explain, warn, and predict, but the administrator remains in control.

### 11. Confidence is earned
Every score, recommendation, warning, and automation must answer: **Why?** Opaque intelligence does not earn trust.

## How We Measure Success

We do not measure success by feature count. We measure it by fewer mistakes, faster recovery, lower cognitive load, clearer priorities, and greater operational confidence.

## Product Standard

Before adding a feature, ask:

1. Does it solve a real operational problem?
2. Does it improve administrator confidence?
3. Can the platform explain its reasoning?
4. Is the safe path the easiest path?

If the answer is no, the feature is not ready.

> **Confidence is the product.**
