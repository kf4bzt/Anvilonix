# Unified workspace migration

The original read-only preview has been promoted to the default Anvilonix UI.
Live: https://dashboard.timsseclab.com/workspace/
Legacy overview: retired; `/classic/` redirects to `/workspace/`.

Version 0.2.1 provides native infrastructure, deployment and operation-history
workflows. See README.md for capabilities, persistence, identity requirements and
remaining migration boundaries. Control, Deploy, Monitoring and Backups remain
running during the transition. No existing user data is moved or deleted.

Validation (2026-10-09): 26 automated tests pass. Browser checks cover native
connection setup, live resource loading, deployment review on desktop and mobile,
and all six modules. A temporary Nginx deployment named anvilonix-unified-check
was created through the native UI, reached Ready, received a description edit,
and passed graceful stop/start checks. Its operation history survived the final
application restart. Stopped state correctly removed its ready badge and launch
URL. The identity-checked native deletion then removed the test instance and
retained its history. No other instance was modified by this validation.

The live image is pinned in docker-compose.yml. Native operation
and deployment history uses anvilonix-workspace-data, a 1Gi RWO PVC. Backup
requests require the existing Control trigger integration; backup creation,
policy editing and restore completion were not exercised in this validation.
