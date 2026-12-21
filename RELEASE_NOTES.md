# Mock & Replay Harness v4.1.1 Release Notes

**Mock & Replay Harness v4.1.1** (`mock-replay-harness`) transforms the repository into a complete, production-ready open-source developer package with modern TypeScript-aware linting, standardized formatting, automated Git hooks, hardened CI/CD workflows, structured GitHub collaboration templates, contributor and AI-agent guides, and redesigned documentation — with **zero breaking changes** and **zero runtime dependencies**.

## What's New in v4.1.1

### Added

- **Prettier & EditorConfig Standardization**: Added `.prettierrc.json`, `.prettierignore`, and `.editorconfig` enforcing consistent formatting across TypeScript, JavaScript, JSON, YAML, HTML, and Markdown (`npm run format` / `npm run format:check`).
- **Modern TypeScript-Aware ESLint v9**: Added `eslint.config.js` using ESLint v9 flat config, `typescript-eslint` (`recommendedTypeChecked`), `eslint-config-prettier`, browser-safe module boundary enforcement (`no-restricted-imports` blocking `node:*` in browser-shared `src/` modules), and a project-local `mrh/no-coverage-ignore` rule (`npm run lint` / `npm run lint:fix`).
- **Automated Git Hooks & Commit Validation**: Added Husky v9 hooks (`.husky/pre-commit`, `.husky/commit-msg`, `.husky/pre-push`), `lint-staged`, and Commitlint (`commitlint.config.js`) enforcing staged formatting/linting, Conventional Commits, and pre-push type/lint/build/test checks while staying CI-safe.
- **Community, Contributor & AI Agent Guides**: Added [`AGENTS.md`](./AGENTS.md), [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) (Contributor Covenant v2.1), and [`CONTRIBUTING.md`](./CONTRIBUTING.md).
- **GitHub Issue, Pull Request & Discussion Templates**: Added structured YAML issue forms (`.github/ISSUE_TEMPLATE/`), `.github/PULL_REQUEST_TEMPLATE.md`, and `.github/DISCUSSION_TEMPLATE/` category forms for Q&A, Ideas, Show & Tell, General, and Announcements.
- **Unified Developer Scripts**: Added `npm run validate`, `npm run dev`, `npm run format`, `npm run lint:fix`, `npm run test:vite-compat`, and `npm run prepare` (keeping `npm run verify` as a backward-compatible alias).

### Changed

- **GitHub Actions CI/CD**: Updated `.github/workflows/ci.yml` and `.github/workflows/publish-github-package.yml` with concurrency cancellation, `HUSKY=0`, gated `quality` -> Node 18/20/22/24 & Vite 4/5/6 job dependencies, least-privilege permissions, and coverage artifact uploads.
- **Redesigned Documentation**: Reorganized [`README.md`](./README.md) with structured tables for APIs, configuration options, scripts, error classes, and runtime compatibility alongside quick-start, testing, development setup, and architecture documentation.

### Improved

- **Type Safety & Safe Object Serialization**: Fixed type-checked ESLint diagnostics across `src/` and `tests/` and introduced `formatUnknownValue()` in `src/core/shared.ts` so object payloads passed to `serializeWebSocketPayload()`, `formatSSEEvent()`, OpenAPI path parameter examples, and config errors serialize cleanly as JSON rather than `"[object Object]"`.
- **100% Test Coverage Preserved**: Maintained **100% Statements, 100% Branches, 100% Functions, and 100% Lines** across all 32 source modules with zero coverage-ignore directives.

### Removed

- Removed legacy `scripts/lint.mjs`, fully superseded by ESLint v9 and Prettier.

## Full Backward Compatibility

**v4.1.1** is a drop-in patch release with zero breaking changes for v1.x–v4.1.0 consumers, fixture files (`schemaVersion: 1`), public APIs, CLI commands, and Vite plugin configurations. See [`MIGRATION.md`](./MIGRATION.md) and [`CHANGELOG.md`](./CHANGELOG.md) for full details.

## Install

```bash
npm install -D mock-replay-harness@4.1.1
```
