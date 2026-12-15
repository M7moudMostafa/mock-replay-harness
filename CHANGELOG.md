# Changelog

All notable changes to **Mock & Replay Harness** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
