# Changelog

All notable changes to **Mock & Replay Harness** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.1.0] - 2026-12-18

### Added
- **Contract-First Seeding & OpenAPI Import (`src/core/seeder.js`, `src/cli.js`)**:
  - Added `mock-replay-harness seed <METHOD> <URL>` CLI command to generate sanitized fixtures from sample JSON files or inline JSON before a backend exists.
  - Added `mock-replay-harness import-openapi <spec.json>` CLI command (and `createSeedFixture` / `generateFixturesFromOpenApi` core helpers) to generate seeded fixtures and scenarios from OpenAPI 3.x / Swagger 2.0 specs with `$ref` and schema synthesis.
  - Seeded fixtures (`seeded: true`) are automatically replaced when real responses are recorded in `record` mode.
- **Named Scenarios (`scenario`)**:
  - Added `scenario` support across `MockReplayEngine`, `FixtureStore`, `installHarness`, `installServerHarness`, and `stateful.scenarioHeader` so developers can switch between `"default"`, `"empty"`, `"error"`, and custom scenarios while sharing untagged endpoints.
- **Next.js App Router / Node Server Support (`mock-replay-harness/server`)**:
  - Added `installServerHarness` (`src/server/index.js`) for server-side `fetch` interception backed by `FixtureStore` in Next.js App Router (`instrumentation.js`) and SSR environments.
  - Added a complete Next.js App Router example in [`examples/nextjs-app-router/`](./examples/nextjs-app-router/README.md).

## [2.0.1] - 2026-12-18

### Added
- **Interactive v2.0.0 Demo Application (`demo/`)**: Expanded the Vite + Node demo with interactive controls and endpoints for Smart Request Matching, Request Sequencing & Polling, Isolated Sessions (`session-a` vs `session-b`), Stateful Auth + CRUD workflows, Secret Sanitization inspection, and pre-recorded sanitized fixtures (`demo/fixtures/demo-session.json`).

### Changed
- Updated `README.md` with full walkthrough instructions for the interactive v2.0.0 demo application.

## [2.0.0] - 2026-12-18

### Added
- **Smart Request Matching (`src/core/matcher.js`)**:
  - Added `normalizeRequest()` and `createRequestMatcher()` alongside enhanced `normalizeUrl()` and `buildRequestSignature()`.
  - Added modular `matching` configuration supporting `ignoreQueryParams`, `ignoreBodyFields`, `ignoreHeaders`, `matchHeaders` (`string[]` or `"all"`), nested JSON `ignorePaths` (`$.metadata.generatedAt`, `$.items[*].id`, `$.audit[0].trace`, `$..field`), opt-in `ignoreUuids`, `ignoreTimestamps`, `ignoreNonces`, custom `ignorePatterns`, and `normalizeTrailingSlash`.
  - Added `matching.exact: true` exact-match mode for strict, unnormalized matching.
- **Stateful Replay Engine (`src/core/session.js`, `src/core/engine.js`)**:
  - Added isolated session management with zero global mutable state (`createSession`, `getSession`, `setActiveSession`, `getActiveSession`, `listSessions`, `resetSession`, `resetAllSessions`, `deleteSession`, `getSessionHistory`).
  - Added optional HTTP header-based session routing (`stateful.sessionHeader`).
  - Added per-session interaction history, stats, custom state bag, and session-scoped fixture isolation.
- **Request Sequencing & Polling Support (`src/core/session.js`, `src/core/store.js`, `src/core/engine.js`)**:
  - Preserves recording order (`sequenceIndex`, `order`) for repeated requests to the same endpoint in both `MockReplayEngine` and `FixtureStore`.
  - Added configurable exhaustion strategies (`sequencing.onExhausted`: `"repeat-last"`, `"cycle"`, `"error"`, `"fallback"`) with `MockReplaySequenceExhaustedError` (subclass of `MockReplayMissError`) and `fallbackResponse` support.
  - Added `resetSequence(signature?, sessionId?)` to reset individual or all sequence cursors.
- **Automatic Secret & Sensitive Data Sanitization (`src/core/sanitizer.js`)**:
  - Added security-first `createSanitizer()` and `sanitizeValue()` with comprehensive default rules covering Authorization headers, Bearer/Basic tokens, JWTs, access/refresh tokens, API keys, passwords, cookies, and session IDs.
  - Added support for custom `fields`, `headers`, JSON `paths`, regex `patterns`, custom `replacement` values, JSON string body sanitization, and URL query parameter sanitization.
  - Ensures request signatures and persisted fixture files never contain raw secrets while never mutating original application requests or responses.
  - Added server-side defense-in-depth sanitization in the Vite dev server `/__mock_replay/record` middleware.
- **Configuration Validation (`src/core/config.js`, `src/core/types.js`)**:
  - Added `normalizeConfig()` and `MockReplayConfigError` for eager validation of all v1 and v2 options.
- **Documentation & Migration Guide**:
  - Updated `README.md` with full v2.0.0 documentation, examples, troubleshooting, and API/configuration reference.
  - Added [`MIGRATION.md`](./MIGRATION.md) covering upgrades from v1.x to v2.0.0.

### Changed
- `MockReplayEngine` now defaults `sequencing.enabled` to `true` (with `onExhausted: "repeat-last"`), preserving multiple recorded responses per signature while keeping single-fixture v1 behavior identical.
- `MockReplayEngine.computeSignature()` sanitizes request inputs when `sanitization.enabled` is `true` so raw secrets are never written into persisted `signature` strings.
- Enhanced `mock-replay-harness` CLI `inspect`, `stats`, and `validate` commands to display sequence indices, unique endpoint counts, and session counts.
- Updated `mockReplayVitePlugin` to forward all v2 options (including `RegExp` serialization/revival) and report v2 status flags on `/__mock_replay/status`.

## [1.1.1] - 2026-12-15

### Changed
- Updated `README.md` and `RELEASE_NOTES.md` to use pure JavaScript examples (`vite.config.js`, `.js` snippets) with npm and license badges and no TypeScript references.

## [1.1.0] - 2026-12-14

### Changed
- Converted the entire codebase and test suite to zero-build pure JavaScript (ESM), shipping `src/` directly without a TypeScript compilation step.
- Updated Vite plugin to inject the virtual client via `src="/@id/__x00__virtual:mock-replay-harness/client"` and register the package source directory in `server.fs.allow`.
- CLI now reads the version dynamically from `package.json`.

## [1.0.0] - 2026-12-14

### Added
- **Core Recording & Replay Engine (`MockReplayEngine`)**: Supports `record`, `replay`, `strict`, `auto`, and `passthrough` modes with runtime stats and lifecycle callbacks (`onRecord`, `onReplay`, `onMiss`).
- **Deterministic Request Matching (`buildRequestSignature`, `normalizeUrl`, `shouldInterceptUrl`)**: Deep JSON key sorting, query parameter sorting, volatile field/query-param stripping, optional header matching, and include/exclude URL filtering.
- **Sensitive Data Scrubber (`scrubObject`, `normalizeHeaders`)**: Recursive case-insensitive redaction with circular-reference protection.
- **Local Filesystem Persistence (`FixtureStore`)**: Atomic JSON fixture storage with schema versioning (`schemaVersion: 1`) and legacy array compatibility.
- **Automatic Fetch Interception (`installFetchHarness`)**: Intercepts `string`, `URL`, and `Request` calls; handles JSON, plain text, and `204` responses; enforces zero backend requests in `replay` mode.
- **Automatic XMLHttpRequest Interception (`installXHRHarness`)**: Full XHR lifecycle recording and offline replay emulation with zero backend requests in `replay` mode.
- **Unified Browser Controller (`installHarness`)**: Single API to install, configure, inspect, and uninstall both Fetch and XHR interceptors.
- **Vite Plugin (`mockReplayVitePlugin` / `mockReplayHarness`)**: Zero-config Vite dev server middleware, HTML fixture injection, and automatic client bootstrap via virtual module.
- **CLI (`mock-replay-harness`)**: `inspect`, `stats`, `validate`, and `clear` commands for managing local fixture files.
- **TypeScript Support**: Full strict TypeScript implementation with generated `.d.ts` type declarations for all package exports.
- **Demo Application**: Interactive Vite + REST backend demo showcasing the full record -> stop backend -> replay offline workflow.
