# ADR 0001: Operational Confidence as a shared platform service

- Status: Accepted
- Milestone: One — Operational Confidence

## Context

Infrastructure tools commonly expose state without helping administrators judge whether that state is trustworthy. Incus Control needs a consistent, explainable model that can be consumed by the Dashboard, Workloads, Recovery Center, recommendations, and future intelligent assistance.

## Decision

Operational Confidence is implemented as a deterministic backend service. It evaluates explicit signals, returns category scores and recommendations, and never hides deductions. The frontend renders the result but does not invent scores.

## Consequences

- Every score can be explained.
- All workspaces use one scoring language.
- Missing telemetry is represented honestly rather than guessed.
- Future signals can be added without replacing the UI contract.
- AI may interpret confidence results, but does not create ungrounded scores.
