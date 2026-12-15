# GitHub Workflows

Repository: https://github.com/homer05/MMM-SynPhotoSlideshow

## pr-checks.yml

Automated checks that run on every pull request to the `main` branch.

### What it does:

1. **Typecheck** – Runs `npm run typecheck` (`tsc --noEmit`)
2. **Linting** – Runs `npm run lint` (`lint:check`: ESLint and Prettier check only, no `--fix`)
3. **Unit Tests** – Runs `npm test`
4. **Coverage** – Generates test coverage report (Node.js 20.x only)
5. **Multi-version Testing** – Node.js 18.x, 20.x, and **22.x**, with `fail-fast: false` so every matrix job reports its own result

### Node.js 22

The matrix already includes `22.x`. `actions/setup-node@v4` and `actions/checkout@v4` are compatible with Node 22 on `ubuntu-latest`. No workflow change was required for Node 22 support.

Coverage remains on Node.js 20.x only to avoid duplicate uploads.

### Requirements:

- All tests must pass
- Linting must pass
- Runs on Ubuntu latest

## sonarcloud.yml

**Disabled.** The workflow only accepts `workflow_dispatch` and does not run on push or pull request.

Re-enable only after:

1. A SonarCloud project exists for this repository
2. `SONAR_TOKEN` is set in repository secrets
3. `sonar-project.properties` matches that organization and project key
