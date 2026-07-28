# Incus Control v0.2.0-alpha.18

## Milestone One — Operational Confidence

Alpha 18 establishes the product's defining concept: **confidence is the product**.

### Added

- Project manifesto and product decision framework.
- ADR documenting Operational Confidence as a shared backend service.
- Deterministic Confidence Engine with seven weighted, explainable factors.
- Authenticated confidence API for environment and workload scores.
- Infrastructure Confidence dashboard with category summaries and Advisor recommendation.
- Per-workload confidence indicators in workload tables.
- Expandable “Why this score?” explanation in the workload drawer.
- Recommendations with visible potential score gains.
- Workload Center average confidence score.

### Scoring model

- Workload state: 20
- Recovery: 20
- Host health: 15
- Storage: 15
- Networking: 10
- Resource pressure: 10
- Maintenance visibility: 10

Missing telemetry is disclosed and receives partial credit; it is never silently treated as healthy.
