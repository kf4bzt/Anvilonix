# Development Workflow

## Branches

- `main` — stable, deployable releases
- `develop` — integration branch for the next release
- `feature/<name>` — isolated feature work
- `fix/<name>` — bug fixes
- `release/<version>` — final release stabilization

## Definition of done

A change is complete when:

- the intended workflow works in a clean environment;
- permissions and error paths are considered;
- existing automated tests pass;
- new behavior has appropriate tests where practical;
- deployment instructions remain accurate;
- user-visible changes are recorded in the changelog;
- destructive actions include confirmation and useful error messages.

## Local setup

```bash
npm ci
cp .env.example .env
cp config.example.json config.json
npm test
npm start
```

Do not commit production credentials, certificates, private keys, session secrets, or real user databases.

## Frontend layout

`public/app.js` is only the entry point. The UI lives in `public/ui/*.js`, one module per area
(dashboard, instances, drawer, resources, cluster, jarvis, ...), loaded as native ES modules.

- **Shared state:** module-level values that more than one file reassigns live on `appState` in
  `public/ui/state.js` (e.g. `appState.currentServer`). Imports are read-only live bindings, so a
  bare `let` can't be assigned from another module. Collections mutated in place (`Set`/`Map`) are
  plain exports from the same file.
- **Event wiring:** each module that registers listeners exports a `wireX()` function, and
  `app.js` calls them in page order once every module has loaded. Don't add top-level
  `addEventListener` calls to a module; put them in its `wire` function.
- **Tests:** the UI tests assert on source text, so they read it through `test/_appSource.js`,
  which stitches `public/ui/*.js` and `app.js` back into one string.

## Release checks

```bash
npm ci
npm test
docker build -t incus-control:<version> .
```

Then validate login, server selection, instance listing, instance actions, health views, console access, role restrictions, and container startup in the target environment.
