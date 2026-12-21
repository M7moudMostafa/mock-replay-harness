# Contributing to Mock & Replay Harness

Thank you for your interest in contributing to **Mock & Replay Harness**! Whether you are fixing a bug, adding a protocol capability, improving documentation, or helping answer community questions, your contributions are welcome.

All participants in this project are expected to uphold our [Code of Conduct](./CODE_OF_CONDUCT.md).

---

## Where to Start: Issues vs. Discussions

Choosing the right channel helps maintainers respond faster:

| Need                                                 | Where to Go                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Reproducible bug or regression                       | [Open a Bug Report](https://github.com/M7moudMostafa/mock-replay-harness/issues/new?template=bug_report.yml)             |
| Well-scoped new feature or API enhancement           | [Open a Feature Request](https://github.com/M7moudMostafa/mock-replay-harness/issues/new?template=feature_request.yml)   |
| Documentation fix or missing example                 | [Open a Documentation Issue](https://github.com/M7moudMostafa/mock-replay-harness/issues/new?template=documentation.yml) |
| Usage question, setup help, or troubleshooting       | [Start a Q&A Discussion](https://github.com/M7moudMostafa/mock-replay-harness/discussions/categories/q-a)                |
| Early-stage idea or architecture brainstorm          | [Start an Ideas Discussion](https://github.com/M7moudMostafa/mock-replay-harness/discussions/categories/ideas)           |
| Security vulnerability or secret-sanitization bypass | [Report privately via Security Advisories](https://github.com/M7moudMostafa/mock-replay-harness/security/advisories/new) |

---

## Prerequisites

- **Node.js** `>= 18.0.0` (LTS 20 or 22 recommended)
- **npm** (ships with Node.js)
- **Git**

---

## Contribution Workflow

Follow these steps for any code or documentation contribution:

### 1. Fork the Repository

Click **Fork** on the [Mock & Replay Harness GitHub repository](https://github.com/M7moudMostafa/mock-replay-harness) to create your personal copy.

### 2. Clone Your Fork

```bash
git clone https://github.com/<your-username>/mock-replay-harness.git
cd mock-replay-harness
git remote add upstream https://github.com/M7moudMostafa/mock-replay-harness.git
```

### 3. Install Dependencies

```bash
npm ci
```

This installs all development dependencies and automatically configures Husky Git hooks via `prepare`.

### 4. Create a Feature or Bug-Fix Branch

Always branch from an up-to-date `main` branch:

```bash
git checkout main
git pull upstream main
git checkout -b fix/short-descriptive-name
```

#### Branch Naming Conventions

Use concise, lowercase `kebab-case` names prefixed by change type:

- `feat/<short-description>` — New features or enhancements (e.g., `feat/graphql-subscriptions`)
- `fix/<short-description>` — Bug fixes (e.g., `fix/xhr-abort-race`)
- `docs/<short-description>` — Documentation or example updates (e.g., `docs/nextjs-app-router-guide`)
- `refactor/<short-description>` — Internal code cleanup with no behavior change
- `test/<short-description>` — Test suite improvements
- `chore/<short-description>` — Tooling, CI, or maintenance tasks

### 5. Follow Project Coding Standards

Before writing code, review the core architectural rules (also documented in [`AGENTS.md`](./AGENTS.md)):

- **Zero Runtime Dependencies**: Never add packages to `"dependencies"` in `package.json`.
- **Strict TypeScript**: Code must pass `tsc --noEmit` with strict mode enabled. Avoid `any` in `src/`, and never use `@ts-ignore`, `@ts-nocheck`, or coverage-ignore pragmas (`v8 ignore`, `c8 ignore`, `istanbul ignore`).
- **Browser-Safe Boundary**: Do not import `node:*` modules inside `src/browser/` or browser-shared `src/core/` modules (only `src/cli.ts`, `src/core/store.ts`, `src/server/index.ts`, and `src/vite/index.ts` may import Node.js built-ins).
- **Formatting & Linting**: Prettier (`.prettierrc.json`), EditorConfig (`.editorconfig`), and ESLint (`eslint.config.js`) enforce consistent style across TypeScript, JavaScript, JSON, YAML, and Markdown.
- **Backward Compatibility**: Preserve `schemaVersion: 1` fixture compatibility and existing public exports across ESM and CommonJS.

### 6. Add or Update Tests

This repository enforces **100% test coverage** (Statements, Branches, Functions, and Lines) across all source files in `src/`.

- Add unit tests in `tests/` for every new code path and edge case.
- Add or update integration tests (`tests/vite-integration.test.ts`, `tests/realtime-integration.test.ts`, `tests/e2e-multi-protocol.test.ts`) when modifying Vite middleware, server integration, or real-time transport behavior.
- Always clean up mocked globals, local servers, timers, and temporary directories inside `afterEach` or `finally`.

### 7. Run Full Local Validation

Run the complete validation pipeline before committing or pushing:

```bash
npm run validate
```

`npm run validate` executes:

1. `npm run format:check` — Prettier formatting check across the repository.
2. `npm run lint` — TypeScript-aware ESLint checks (including browser-boundary rules).
3. `npm run typecheck` — Strict TypeScript compiler checks (`tsc --noEmit`).
4. `npm run build` — Dual ESM + CommonJS compilation with `.d.ts` declarations and source maps.
5. `npm run build:check` — Export parity, browser bundle (0 Node built-ins), CLI binary, and tarball verification.
6. `npm run test:coverage` — Full unit and integration test suite with 100% coverage enforcement.

To auto-fix formatting or lint issues:

```bash
npm run format
npm run lint:fix
```

### 8. Update Relevant Documentation

- Update [`README.md`](./README.md) whenever public APIs, configuration options, environment variables, or CLI commands change.
- Update [`MIGRATION.md`](./MIGRATION.md) if any behavior or upgrade guidance needs explanation.
- Keep runnable examples under `examples/` synchronized and passing (`npm run test:unit`).

### 9. Commit & Submit a Pull Request

#### Conventional Commit Messages

All commits are validated automatically by Commitlint (`.husky/commit-msg`) using [Conventional Commits](https://www.conventionalcommits.org/):

```text
<type>(<optional scope>): <concise imperative summary>
```

Allowed types:

| Type       | Purpose                                                        |
| ---------- | -------------------------------------------------------------- |
| `feat`     | New feature or public capability                               |
| `fix`      | Bug fix                                                        |
| `docs`     | Documentation-only changes                                     |
| `style`    | Formatting or whitespace changes (no logic changes)            |
| `refactor` | Code restructuring that neither fixes a bug nor adds a feature |
| `perf`     | Performance improvement                                        |
| `test`     | Adding or updating tests                                       |
| `build`    | Changes affecting the build system or devDependencies          |
| `ci`       | GitHub Actions or CI configuration changes                     |
| `chore`    | Routine maintenance tasks                                      |
| `revert`   | Reverting a previous commit                                    |

Examples:

```text
feat(graphql): support custom header matching on persisted queries
fix(xhr): stop replay delivery when aborted during loadstart
docs(readme): add error handling table and troubleshooting guide
test(realtime): add reconnect ordering test for named SSE events
```

#### Automated Git Hooks

Husky runs checks automatically at three stages:

- **`pre-commit`**: Runs `lint-staged` (ESLint + Prettier on staged files only).
- **`commit-msg`**: Validates the commit message against Conventional Commits via Commitlint.
- **`pre-push`**: Runs `typecheck`, `lint`, `format:check`, `build`, and `test`.

Push your branch and open a Pull Request against `main`, filling out every section of `.github/PULL_REQUEST_TEMPLATE.md`:

```bash
git push -u origin fix/short-descriptive-name
```

---

## Contribution Types

### Bug Fixes

- Start by opening or referencing a [Bug Report](https://github.com/M7moudMostafa/mock-replay-harness/issues/new?template=bug_report.yml).
- Include a failing regression test that reproduces the bug before applying the fix.
- Verify that the fix preserves 100% coverage and does not break existing v1–v4 behavior.

### Feature Proposals

- For small, clear improvements, open a [Feature Request](https://github.com/M7moudMostafa/mock-replay-harness/issues/new?template=feature_request.yml) before writing substantial code.
- For larger architectural changes or new protocols, start an [Ideas Discussion](https://github.com/M7moudMostafa/mock-replay-harness/discussions/categories/ideas) first to align on API design, zero-dependency constraints, and backward compatibility.

### Documentation Contributions

- Documentation improvements—fixing typos, clarifying configuration options, expanding examples, or improving error troubleshooting—are always welcome.
- Run `npm run format:check` to confirm Markdown formatting adheres to `.prettierrc.json`.

---

## Code Review Process

1. Automated GitHub Actions CI must pass across formatting, linting, type-checking, package verification, Node.js 18/20/22/24 tests with 100% coverage, and Vite 4/5/6 compatibility.
2. Maintainers review pull requests for correctness, API ergonomics, edge-case coverage, security/sanitization safety, and backward compatibility.
3. Feedback is provided constructively and specifically; keep PRs small and focused so reviews move quickly.
4. Once approved and green, maintainers merge the PR into `main`.

---

## Security-Related Reporting

Please **do not** report security vulnerabilities—including secret-sanitization bypasses, HTML injection issues, or unsafe file-handling bugs—through public GitHub Issues or Discussions.

Instead, submit a private report via [GitHub Security Advisories](https://github.com/M7moudMostafa/mock-replay-harness/security/advisories/new) with reproduction steps and affected versions. Maintainers will acknowledge and coordinate a fix before public disclosure.
