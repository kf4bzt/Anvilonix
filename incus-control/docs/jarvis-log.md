# Jarvis Working Log

Scratch log for the external AI assistant (OpenJarvis) so context survives across
sessions. Newest entries at the top. Keep it short — decisions, open threads, and
anything the next session would otherwise have to rediscover.

## 2026-02-14 — Initial context setup

- Read `README.md`, `PROJECT_OVERVIEW.md`, `DEVELOPMENT.md`, `package.json`, plus the
  `lib/`, `routes/`, `public/ui/`, `test/`, `docs/` listings.
- Repo is at v0.2.0-alpha.31. Milestone One (Operational Confidence) is complete.
- Wrote `docs/jarvis-context.md` — architecture map, conventions, definition of done,
  ground rules (no command execution, no secrets).
- Noted the name collision: in-product "Jarvis" assistant vs. this external assistant.

### Open threads

- Have not read `MANIFESTO.md`, `ROADMAP.md`, `CHANGELOG.md`, or
  `docs/adr/0001-operational-confidence.md` in full yet — do that before proposing
  product-level features.
- Have not reviewed `lib/confidenceEngine.js` or `lib/recommendationsEngine.js` in detail.
- No `AGENTS.md` in the repo; `docs/jarvis-context.md` serves that role for now.
