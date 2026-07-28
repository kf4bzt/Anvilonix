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

## Release checks

```bash
npm ci
npm test
docker build -t incus-control:<version> .
```

Then validate login, server selection, instance listing, instance actions, health views, console access, role restrictions, and container startup in the target environment.
