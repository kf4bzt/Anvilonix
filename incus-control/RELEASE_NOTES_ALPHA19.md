# Incus Control v0.2.0-alpha.19

## Milestone One Complete — Operational Confidence

This release completes the first Operational Confidence milestone.

### Dashboard context correction

Infrastructure Confidence is now strictly dashboard-only. Workload workspaces show average workload confidence, while individual workload drawers show that workload's explainable Operational Confidence.

### Confidence Engine refinement

- Added signal coverage reporting so missing telemetry remains explicit.
- Centralized recommendation generation.
- Added priority, estimated completion time, reason, and potential score improvement to every recommendation.
- Infrastructure recommendations are sorted by operational urgency and value.

### Recommendations Engine

Added `lib/recommendationsEngine.js`, the authoritative service for turning confidence deductions into transparent next actions.

### Operations Center

Added a dedicated Operations Center with:

- Infrastructure confidence summary
- Category confidence
- Prioritized recommendations
- Estimated completion times and confidence gains
- Session operational timeline
- Refresh and verification workflow

### Documentation and quality

- Manifesto and Operational Confidence ADR remain the project's decision framework.
- Added tests for recommendation priority, explainability, Operations Center presence, and dashboard-only confidence visibility.
