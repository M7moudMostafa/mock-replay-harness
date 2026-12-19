# Changelog

All notable changes to **Mock & Replay Harness** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.0.2] - 2026-12-19

### Added
- **GitHub Packages Publishing Workflow (`.github/workflows/publish-github-package.yml`)**:
  - Added automated GitHub Actions workflow triggered on published GitHub Releases and manual `workflow_dispatch` to verify (`npm run verify`) and publish `@m7moudmostafa/mock-replay-harness` to GitHub Packages.

### Changed
- **CI Workflow & Package Metadata (`.github/workflows/ci.yml`, `package.json`)**:
  - Added explicit `permissions: contents: read` to the CI workflow, streamlined the Vite compatibility job setup, and normalized `repository.url` in `package.json`.

## [4.0.1] - 2026-12-19

### Fixed
- **Node.js 18 & 20 Real-Time Integration Compatibility (`tests/helpers/realtime-servers.js`, `tests/realtime-integration.test.js`)**:
  - Added a spec-compliant RFC 6455 TCP WebSocket test client fallback (`createNodeWebSocketClientClass`) used automatically on Node.js 18/20 where global `WebSocket` is not enabled by default, while continuing to test native `globalThis.WebSocket` on Node.js 22+.
- **Node.js 18 HTTP Keep-Alive Shutdown (`tests/vite-integration.test.js`, `tests/e2e-multi-protocol.test.js`, `tests/helpers/realtime-servers.js`)**:
  - Ensured local test HTTP/Vite/WS/SSE servers invoke `closeAllConnections()` and clean up tracked sockets during teardown so idle undici keep-alive connections never stall `server.close()` on Node.js 18.
- **Vite 4 Compatibility Verification (`scripts/test-vite-compat.mjs`, `.github/workflows/ci.yml`)**:
  - Added a standalone Vite 4/5/6 compatibility smoke test (`scripts/test-vite-compat.mjs`) independent of Vitest's `vite >= 5` constraint and updated the GitHub Actions CI matrix to validate Vite 4, 5, and 6 cleanly.

## [4.0.0] - 2026-12-19

**Release Identity:** WebSockets, Server-Sent Events & Effortless Developer Experience

### Added
- **WebSocket Recording & Replay (`src/browser/websocket.js`, `src/core/realtime/binary.js`)**:
  - Added `installWebSocketHarness()` and automatic WebSocket interception inside `installHarness()` and `mockReplay()`.
  - Records full WebSocket lifecycle events (`open`, outgoing `send`, incoming `message`, `error`, `close`) with sequence ordering, subprotocols, extensions, and relative timestamps (`offsetMs`).
  - Supports both UTF-8 text frames and binary frames (`ArrayBuffer`, `TypedArray`, `Blob`) via pure-JS cross-environment base64 serialization respecting `ws.binaryType`.
  - Supports optional `realtime.websocket.syncOutgoing: true` for deterministic request/response WebSocket flows, multiple simultaneous connections, and zero-overhead native `passthrough` mode.
  - Automatically excludes Vite HMR (`excludeProtocols: ["vite-hmr"]`) in the Vite plugin.
- **Server-Sent Events (SSE) Recording & Replay (`src/browser/sse.js`, `src/core/realtime/sse-parser.js`)**:
  - Added `installSSEHarness()` and automatic `EventSource` interception inside `installHarness()` and `mockReplay()`.
  - Captures unnamed `onmessage` events and custom named SSE events registered via `addEventListener(type, listener)`.
  - Preserves event types, `lastEventId`, `data`, ordering, connection errors, and reconnection cycles (`OPEN -> CONNECTING -> OPEN`).
  - Added spec-compliant streaming `createSSEParser()` and `formatSSEEvent()` utilities.
- **Time-Aware Replay Engine (`src/core/realtime/scheduler.js`)**:
  - Added `RealtimeScheduler` supporting `"realtime"` (1×), `"accelerated"` (`speed` multiplier), and `"instant"` (0ms deterministic) playback, `maxDelayMs` delay capping, and deterministic test controls (`pause`, `resume`, `step`, `advanceBy`, `setSpeed`, `stop`, `reset`).
- **Real-Time Session Management (`src/core/realtime/manager.js`, `src/core/store.js`)**:
  - Added `RealtimeSessionManager` grouping real-time events into sanitized sessions with metadata, isolated session/scenario filtering, active connection tracking, and leak-free cleanup (`stopAllRealtime`, `resetRealtime`, `getActiveConnections`, `setReplaySpeed`).
  - Extended `FixtureStore` with `realtimeSessions` persistence, `fixturesDir` directory loading, race-safe atomic temp filenames, and actionable `MockReplayFixtureError` reporting on corrupted files.
- **Effortless Developer Experience & CLI `init` (`src/vite/index.js`, `src/core/logger.js`, `src/cli.js`)**:
  - Exported `mockReplay({ mode, fixturesDir })` directly from `mock-replay-harness` and `mock-replay-harness/vite`.
  - Added `npx mock-replay-harness init` interactive setup command (detects Vite projects, creates `./fixtures` and starter config without overwriting existing files without permission).
  - Added structured developer feedback logger (`createLogger`, startup banner, `[REPLAY]` / `[RECORD]` / `[MISS]` / `[WARN]` formatting) and environment-variable switching (`MOCK_REPLAY_MODE`, `MOCK_REPLAY_SCENARIO`, `MOCK_REPLAY_FIXTURES_DIR`, `MOCK_REPLAY_SPEED`).
- **Quality, Stability & CI/CD (`scripts/lint.mjs`, `scripts/verify-package.mjs`, `.github/workflows/ci.yml`)**:
  - Added automated GitHub Actions CI testing Node.js 18/20/22/24, Vite 4/5/6 compatibility, linting, formatting, browser bundle verification (0 Node built-ins), and package tarball validation.
  - Added real local TCP WebSocket and HTTP SSE server integration tests and runnable verified examples.

## [3.0.0] - 2026-12-19

**Release Identity:** Multi-Protocol Support — RPC & GraphQL Integration

### Added
- **JSON-RPC 2.0 Protocol Support (`src/core/protocols/jsonrpc.js`)**:
  - Automatic detection of JSON-RPC 2.0 single calls, notifications, errors, and batch arrays.
  - Matches requests by `method` and normalized `params` across shared endpoints while ignoring dynamic request `id`s by default (`protocols.jsonRpc.ignoreId: true`).
  - Automatically synchronizes replayed response `id`s (including out-of-order batch replies and falsy `id: 0`) without mutating stored fixtures.
  - Composes batch responses from individually recorded method fixtures when no direct batch fixture exists (`resolveBatchFromIndividual: true`).
- **GraphQL Protocol Support (`src/core/protocols/graphql.js`)**:
  - Built-in zero-dependency GraphQL lexer/parser (`parseGraphQLDocument`, `canonicalizeGraphQLQuery`) that strips comments, whitespace, and commas while preserving string literals and block strings.
  - Recognizes queries, mutations, anonymous operations, multi-operation documents, batch arrays, `GET` query requests, `application/graphql` requests, and Apollo Persisted Queries without misclassifying plain REST `{ query: "..." }` payloads.
  - Matches by operation type, operation name, normalized variables, and (for anonymous operations or `matchQuery: "always"`) canonical query structure while preserving `data`, `errors`, and `extensions`.
- **Modular Smart Matching Engine & Miss Diagnostics (`src/core/protocols/index.js`, `src/core/matcher.js`, `src/core/normalize.js`)**:
  - Added `createProtocolRegistry()` with pluggable protocol matchers (`protocols.custom`, `matching.customMatchers`, `engine.registerProtocol()`), custom matching rules (`matching.rules`), and rich miss diagnostics (`explainMiss()`, `MockReplayMissError.diagnostics`) surfacing closest recorded fixtures and exact diff reasons.

### Fixed
- Fixed an edge case in `src/browser/fetch.js` where an HTTP 200 response with `Content-Type: application/json` and an empty or non-JSON body (such as a JSON-RPC notification response) could attempt to read a consumed body stream twice.
- Hardened `src/browser/xhr.js` timer cleanup on `uninstall()` and ensured `onRecord` errors never cause unhandled promise rejections.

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
- **Smart Request Matching (`src/core/matcher.js`)**: Configurable request normalization, nested JSON `ignorePaths`, opt-in `ignoreUuids`/`ignoreTimestamps`/`ignoreNonces`/`ignorePatterns`, and strict `exact: true` mode.
- **Stateful Replay Engine (`src/core/session.js`, `src/core/engine.js`)**: Isolated sessions, per-endpoint sequence tracking, CRUD reproduction, and zero global mutable state.
- **Request Sequencing & Polling Support (`src/core/session.js`, `src/core/store.js`)**: Ordered replay sequences with `repeat-last`, `cycle`, `error`, and `fallback` policies.
- **Automatic Secret & Sensitive Data Sanitization (`src/core/sanitizer.js`)**: Security-first redaction across headers, bodies, query params, JWT/Bearer/Basic patterns, and signatures.

## [1.1.1] - 2026-12-15

### Changed
- Updated `README.md` and `RELEASE_NOTES.md` to use pure JavaScript examples.

## [1.1.0] - 2026-12-14

### Changed
- Converted the entire codebase and test suite to zero-build pure JavaScript (ESM).

## [1.0.0] - 2026-12-14

### Added
- Initial release with `MockReplayEngine`, `FixtureStore`, `installFetchHarness`, `installXHRHarness`, `installHarness`, `mockReplayVitePlugin`, and `mock-replay-harness` CLI.
