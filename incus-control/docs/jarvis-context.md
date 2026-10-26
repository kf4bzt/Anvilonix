# Jarvis Context Brief

Working notes for the external AI assistant ("Jarvis", OpenJarvis) that edits this repo
alongside the human maintainer. This file is for the *external* assistant, not for the
in-product Jarvis feature (see `lib/assistant.js` — same name, different thing).

## Ground rules

- The assistant **cannot execute commands**. No `npm test`, `npm start`, `git`, `docker`,
  `incus`, or shell access. It reads and writes files only, inside
  `/home/kf4bzt/git/homelab/incus-control` and the other allowed folders.
- The human runs all commands and reports results back.
- `.env` and real credentials/certs are unreadable to the assistant. Never ask it to
  write secrets; use `.env.example` / `config.example.json` as the shape reference.
- Never commit or generate: production credentials, certificates, private keys, session
  secrets, real user databases.

## Project shape (as of v0.2.0-alpha.31)

Node 20+/ESM, Express 4, `node --test`, ESLint flat config, no build step, no bundler.
Dependencies are deliberately thin: `express`, `cookie-session`, `helmet`, `js-yaml`,
`ws`, `bcryptjs` (+ `supertest` for tests). Adding a dependency is a decision, not a
default — prefer the standard library and existing helpers.

```
server.js          entry point, wires routes + WS
routes/*.js        one router per area (instances, servers, alerts, gitops, assistant, ...)
lib/*.js           ~90 single-purpose modules (see below)
public/app.js      UI entry point only
public/ui/*.js     ES modules, one per UI area
test/*.test.js     ~190 test files
docs/adr/          architecture decision records
```

### Backend conventions

- One concern per `lib/` module, small and directly testable (`confidenceEngine.js`,
  `alertEvaluator.js`, `gitopsReconciler.js`). Business logic lives in `lib/`, not in
  routes; routes validate input, call lib, shape the response.
- Incus access goes through `lib/incusClient.js` / `incusTransport.js` /
  `clientFactory.js`. Don't hand-roll HTTP to Incus.
- Async handlers are wrapped with `lib/asyncHandler.js`. Input validation via
  `lib/validate.js`.
- Anything destructive, or anything the assistant proposes, flows through the
  human-approval pipeline: `reviewedNics.js`, `executeApprovedAction.js`,
  `operationalStore.js`, `actionDescriptions.js`.
- Audit every mutating action (`lib/auditLog.js`).

### Frontend conventions

- `public/app.js` is only the entry point. Real code is in `public/ui/*.js` as native ES
  modules — no bundler, no framework.
- Cross-module mutable state lives on `appState` in `public/ui/state.js`
  (e.g. `appState.currentServer`). Bare `let` exports can't be reassigned from another
  module. In-place-mutated collections (`Set`/`Map`) are plain exports from `state.js`.
- Every module that registers listeners exports a `wireX()` function; `app.js` calls them
  in page order. **No top-level `addEventListener`** in a module.
- UI tests assert on *source text* via `test/_appSource.js`, which stitches
  `public/ui/*.js` + `app.js` into one string. So renames, moved blocks, and changed
  strings can break tests even when behavior is fine — mention this when proposing edits.

### Tests

- `npm test` → `node --test`, no framework. Helpers: `test/_agent.js` (HTTP client),
  `test/_sse.js`, `test/_appSource.js`.
- Naming: `<module>.test.js` for lib, `<area>-api.test.js` for routes,
  `<area>-ui.test.js` for frontend source assertions.
- New behavior needs a test "where practical" (DEVELOPMENT.md). For lib changes, a direct
  unit test is expected.

## Definition of done (from DEVELOPMENT.md)

Workflow works in a clean environment · permissions and error paths considered · existing
tests pass · new tests added · deployment docs still accurate · changelog updated for
user-visible changes · destructive actions have confirmation and useful errors.

Branches: `main` (release) ← `develop` (integration) ← `feature/<name>` / `fix/<name>`.

## Product philosophy (from MANIFESTO.md / ADR 0001)

**Confidence is the product.** Every score must be explainable, every deduction must
produce a concrete prioritized recommendation. Prefer reducing uncertainty over exposing
raw power. Fail closed. Human-approved actions only — the in-product assistant proposes,
a human approves. Infrastructure Confidence is dashboard-only; workload views stay
focused on workload health.

When proposing a feature, check it against that promise before writing code.

## How to work with the maintainer

- Give task-shaped requests ("add a storage-pressure rule following `lib/alertRules.js`"),
  not "help with the project".
- The assistant should read the neighboring modules and match their style before writing.
- Session state doesn't persist — decisions go in `docs/jarvis-log.md`.
- The assistant can't verify its own work by running tests. It should state what it
  expects `npm test` to show and let the maintainer confirm.

## Known naming collision

"Jarvis" in this repo means the **in-product assistant** (`lib/assistant.js`,
`lib/assistantProviders/`, `public/ui/jarvis.js`, `routes/assistant.js`). The external
assistant writing this file is a different thing. Use "the external assistant" or
"OpenJarvis" in code comments and docs to avoid confusion.
