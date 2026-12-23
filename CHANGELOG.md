# Changelog

All notable changes to **Mock & Replay Harness** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [4.2.0] - 2026-12-23

**Release Identity:** Chaos Engineering & Visual DevTools Ecosystem (Chaos Engine, Standalone DevTools Studio & Manifest V3 Chrome Extension)

### Added

- **Deterministic Chaos Engineering Engine (`src/core/chaos/`, disabled by default)**:
  - Added predefined network profiles (`online`, `fast-4g`, `regular-4g`, `3g`, `slow-3g`, `offline`) and custom `NetworkProfileConfig` support with request latency, response latency, symmetric jitter, timeout enforcement, bandwidth throttling (`bandwidthBytesPerSec`), and intermittent connectivity drops.
  - Added 7 network failure injection modes (`disconnect`, `connection-reset`, `abort`, `timeout`, `intermittent`, `dns-failure`, `random-network`) throwing typed `MockReplayChaosError` (`code: "MOCK_REPLAY_CHAOS_ERROR"`), mapping cleanly to XHR events, WebSocket `1006` closes, SSE errors, Node.js `http` errors, and Playwright `route.abort(...)` codes.
  - Added configurable HTTP error injection (`400`, `401`, `403`, `404`, `408`, `429`, `500`, `502`, `503`, `504`, or custom status codes) with custom headers, custom response bodies, `probability`, `consecutiveFailures`, and `recoveryAfter` state-machine cycles.
  - Added 8 malformed response simulation modes (`invalid-json`, `empty`, `truncated`, `missing-fields`, `wrong-types`, `unexpected-structure`, `invalid-headers`, `unexpected-content-type`) compatible with REST, JSON-RPC 2.0, GraphQL, WebSocket, and SSE without mutating stored fixtures.
  - Added prioritized `ChaosScenario` management (`addChaosScenario`, `removeChaosScenario`, `listChaosScenarios`, `activateChaosScenario`, `deactivateChaosScenario`, `setChaosSeed`, `resetChaos`, `getChaosStats`, URL/method/protocol scoping, `durationMs`, `maxExecutions`) backed by deterministic seeded Mulberry32 + FNV-1a PRNG (`SeededRandom`) for reproducible parallel tests and CI runs.
  - Integrated Chaos seamlessly across Fetch, XHR, WebSocket, SSE, Node.js `node:http`/`node:https`, Vitest, and Playwright across `record`, `replay`, `auto`, `passthrough`, and `strict` modes.
- **Core DevTools Subsystems (`src/core/devtools/`, 100% browser-safe)**:
  - Added structural JSON, HTTP request, and HTTP response diff comparator (`compareJsonValues`, `compareRequests`, `compareResponses`).
  - Added non-destructive `LiveOverrideStore` allowing runtime response status, header, and body overrides without modifying original recordings unless explicitly committed.
  - Added bounded, automatically sanitized `ActivityMonitor` capturing replay, record, miss, passthrough, override, strict violation, and chaos events with pub/sub error isolation.
  - Added versioned, strictly allowlisted DevTools v1 communication protocol (`DEVTOOLS_CHANNEL`, `DEVTOOLS_PROTOCOL_VERSION`, `DEVTOOLS_ACTIONS`, `validateDevToolsRequest`, `createDevToolsController`).
- **Standalone DevTools Studio (`mock-replay-harness/devtools`, `src/devtools/`, CLI `studio`, Vite `devtools`)**:
  - Added zero-dependency Node.js HTTP + SSE DevTools Studio server (`startDevToolsStudio`) bound to `127.0.0.1` with cryptographic timing-safe auth token verification, origin validation (`403` on cross-origin), 5 MB payload cap, and strict CSP (`script-src 'self'; style-src 'self'`).
  - Added responsive 8-view DevTools Studio UI (`renderDevToolsStudioHtml`, `renderDevToolsStudioCss`, `renderDevToolsStudioScript`) covering Dashboard, Recordings Explorer, Request/Response Inspector, Live Response Editor, Chaos Scenario Manager, Network Simulator, Request Comparator, and Activity Monitor with XSS-safe DOM rendering.
  - Added `npx mock-replay-harness studio` CLI command and opt-in Vite plugin `devtools: true` middleware (`/__mock_replay/devtools`).
  - Added origin-validated browser `window.postMessage` bridge (`installDevToolsBridge` in `mock-replay-harness/browser`, auto-installed when `installHarness({ devtools: true })`).
- **Manifest V3 Chrome Extension (`extensions/chrome/`, mirrored to `dist/chrome-extension/`)**:
  - Built least-privilege Manifest V3 extension (`permissions: ["activeTab", "storage"]`, localhost-only content scripts, strict MV3 CSP, zero `host_permissions`).
  - Implemented MV3 suspension-resilient service worker (`background.js` with `chrome.storage.session`), origin-validated content script bridge (`content.js`), quick-control Popup (`popup.html`/`popup.js`), and dedicated **`Mock Replay Harness`** Chrome DevTools panel (`devtools.js` + `panel.html`/`panel.js`) delivering all 8 visual views.
- **Documentation & Examples**:
  - Added dedicated guides: [`docs/CHAOS_ENGINE.md`](./docs/CHAOS_ENGINE.md), [`docs/DEVTOOLS_STUDIO.md`](./docs/DEVTOOLS_STUDIO.md), [`docs/CHROME_EXTENSION.md`](./docs/CHROME_EXTENSION.md), and [`docs/SECURITY.md`](./docs/SECURITY.md).
  - Added practical examples: [`examples/chaos-engineering/`](./examples/chaos-engineering/README.md), [`examples/devtools-studio/`](./examples/devtools-studio/README.md), and [`examples/react-app/`](./examples/react-app/README.md).

### Changed

- Added dual ESM & CommonJS subpath export for `mock-replay-harness/devtools` (`package.json`, `scripts/verify-package.mjs`) and bundled `dist/chrome-extension/` during `npm run build` (`scripts/build.mjs`), preserving zero runtime dependencies and 100% browser-safe `mock-replay-harness/browser` bundling.

## [4.1.2] - 2026-12-23

**Release Identity:** Automated Testing Ecosystem (Vitest & Playwright E2E), First-Class Strict Mode, Pure Node.js Environment Support & CI/CD Readiness

### Added

- **First-Class Vitest Integration (`mock-replay-harness/vitest`, `src/vitest/index.ts`)**:
  - Added `createVitestHarness()`, `setupMockReplay()`, `withMockReplay()`, and `createVitestFixture()` (compatible with Vitest `test.extend()` destructured fixtures) for deterministic, isolated unit and integration tests across REST, JSON-RPC 2.0, GraphQL, WebSocket, and SSE in both Node.js and DOM (`happy-dom` / `jsdom`) environments.
  - Added reusable testing assertions (`assertRequested`, `assertNotRequested`, `assertRequestCount`, `assertNoMisses`, `assertNoStrictViolations`, `assertAllFixturesUsed`, `assertStrict`, `assertRealtimeReplayed`, `getInteractions`, `getTestSummary`, `formatTestSummary`, `MockReplayAssertionError`) and Vitest `expect.extend()` custom matchers (`mockReplayMatchers`, `registerMockReplayMatchers`: `toHaveReplayed`, `toHaveRequested`, `toHaveNoMissedRequests`, `toHaveNoStrictViolations`, `toHaveUsedAllFixtures`, `toHaveReplayedRealtime`).
- **First-Class Playwright E2E Integration (`mock-replay-harness/playwright`, `src/playwright/index.ts`)**:
  - Added `attachPlaywrightHarness()`, `createPlaywrightFixture()` (supporting both `"page"` and `"context"` targets with automatic `testInfo` parallel-worker isolation), and `createPlaywrightInitScript()` with zero runtime dependency on `@playwright/test`.
  - Supports browser network interception via `page.route()` / `context.route()` (REST, JSON-RPC 2.0, GraphQL, and `text/event-stream` SSE recording/replay) and `routeWebSocket()` (text and base64-encoded binary WebSocket recording/replay with `RealtimeScheduler` and `syncOutgoing`), plus optional hybrid Node.js `fetch` and `node:http`/`node:https` interception sharing the same isolated engine.
- **First-Class Strict Mode (`src/core/strict.ts`, `MockReplayStrictError`)**:
  - Upgraded `"strict"` mode from a replay alias into a comprehensive deterministic enforcement mode (`mode: "strict"` or `strict: true | StrictModeOptions`) with structured `StrictViolation` tracking (`missing-fixture`, `request-mismatch`, `sequence-exhausted`, `unexpected-request`, `response-mismatch`, `realtime-miss`, `passthrough-blocked`, `unused-fixture`), automatic sequence exhaustion failure, response integrity validation, custom `validateMatch` hooks, unused fixture tracking (`getUnusedFixtures()`), and `assertStrict()`.
  - Added stable `readonly code` properties across all custom error classes (`MOCK_REPLAY_CONFIG_ERROR`, `MOCK_REPLAY_MISS`, `MOCK_REPLAY_SEQUENCE_EXHAUSTED`, `MOCK_REPLAY_FIXTURE_ERROR`, `MOCK_REPLAY_STRICT_ERROR`, `MOCK_REPLAY_ASSERTION_ERROR`).
- **Pure Node.js Environment Support (`src/server/node-http.ts`, `src/server/node-realtime.ts`, `src/server/index.ts`)**:
  - Added `installNodeHttpHarness()` and `parseNodeHttpArgs()` for zero-dependency recording and deterministic offline replay of native Node.js `node:http` and `node:https` clients (`http.request`, `http.get`, `https.request`, `https.get`).
  - Added pure-Node real-time support (`replayRealtimeInNode()`, `createNodeFetchEventSourceClass()`, `createNodeReplayWebSocketClass()`) enabling WebSocket and SSE recording/replay directly in Node.js 18–24 without requiring `window`, `document`, `happy-dom`, or `jsdom`.
  - Enhanced `installServerHarness()` with `interceptFetch`, `interceptNodeHttp`, `readOnly`, `saveFixtures()`, and strict mode controller methods.
- **CI/CD Readiness & Parallel Test Isolation (`src/testing/ci.ts`, `src/testing/isolation.ts`)**:
  - Added `isCIEnvironment()`, `resolveTestMode()` (automatically enforcing `"strict"` mode and blocking accidental `"record"` mode in CI), `hashTestIdentifier()`, `slugifyTestSegment()`, `resolveTestFixturePath()`, and `createIsolatedSessionId()` for collision-free parallel Vitest threads and sharded Playwright workers.
  - Added runnable examples (`examples/vitest-testing/`, `examples/playwright-e2e/`) verified automatically by `tests/examples.test.ts` and practical CI/CD pipeline templates (`examples/ci-cd/` for GitHub Actions, GitLab CI, CircleCI, and Azure Pipelines).

### Changed

- **Package Exports & Optional Peer Dependencies (`package.json`, `scripts/verify-package.mjs`)**:
  - Added dual ESM & CommonJS subpath exports for `mock-replay-harness/vitest` and `mock-replay-harness/playwright` with matching `.d.ts`, `.d.ts.map`, and `.js.map` files, while maintaining zero runtime dependencies and a 100% browser-safe `mock-replay-harness/browser` bundle.
  - Added optional peer dependency declarations for `vitest >= 1.0.0` and `@playwright/test >= 1.40.0`.

## [4.1.1] - 2026-12-21

**Release Identity:** Production Developer Experience, Modern Linting & Formatting, Automated Git Hooks, CI Hardening & Open-Source Standards

### Added

- **Prettier & EditorConfig Standardization (`.prettierrc.json`, `.prettierignore`, `.editorconfig`)**:
  - Configured Prettier across TypeScript, JavaScript, JSON, YAML, HTML, and Markdown with explicit per-format overrides aligned with `.editorconfig` (`UTF-8`, `LF`, 2-space indentation, final newline, and trailing whitespace removal).
  - Added `npm run format` and `npm run format:check` scripts.
- **Modern TypeScript-Aware ESLint v9 Configuration (`eslint.config.js`)**:
  - Adopted ESLint v9 flat config with `typescript-eslint` (`recommendedTypeChecked`) and `eslint-config-prettier` to enforce unused variable/import detection, strict type safety in `src/`, browser-safe module boundaries (`no-restricted-imports` blocking `node:*` outside Node-only modules), and a project-local `mrh/no-coverage-ignore` rule forbidding `v8`/`c8`/`istanbul` coverage-ignore pragmas.
  - Added `npm run lint` and `npm run lint:fix` scripts with tailored rules for tests, scripts, examples, and the interactive demo.
- **Automated Git Hooks & Commit Validation (`.husky/`, `commitlint.config.js`, `lint-staged`)**:
  - Added Husky v9 hooks for `pre-commit` (`lint-staged` ESLint + Prettier on staged files), `commit-msg` (Commitlint enforcing Conventional Commits), and `pre-push` (`typecheck`, `lint`, `format:check`, `build`, and `test`), with CI-safe guards (`CI=true` / `HUSKY=0`).
- **Open-Source Community, Contributor & AI Agent Documentation**:
  - Added [`AGENTS.md`](./AGENTS.md) with repository-specific architectural invariants, coding standards, testing requirements, and strict operational rules for AI coding agents.
  - Added [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) (Contributor Covenant v2.1) and [`CONTRIBUTING.md`](./CONTRIBUTING.md) covering the end-to-end contribution workflow, branch naming, Conventional Commits, testing expectations, and private security reporting.
- **Structured GitHub Collaboration Templates**:
  - Added YAML GitHub Issue Forms (`.github/ISSUE_TEMPLATE/bug_report.yml`, `feature_request.yml`, `documentation.yml`, `task.yml`, and `config.yml`), Pull Request Template (`.github/PULL_REQUEST_TEMPLATE.md`), and GitHub Discussions category forms (`.github/DISCUSSION_TEMPLATE/q-a.yml`, `ideas.yml`, `show-and-tell.yml`, `general.yml`, `announcements.yml`).
- **Unified Developer Workflow Scripts (`package.json`)**:
  - Added `dev`, `lint:fix`, `format`, `test:vite-compat`, `validate`, and `prepare` scripts while preserving `verify` as an alias for `validate` and updating `clean` to clear both `dist/` and `coverage/`.

### Changed

- **GitHub Actions CI/CD Pipeline (`.github/workflows/ci.yml`, `.github/workflows/publish-github-package.yml`)**:
  - Added workflow-level `concurrency` cancellation and `HUSKY: "0"`, gated the Node.js 18/20/22/24 and Vite 4/5/6 test matrices on a fast `quality` job (`format:check`, `lint`, `typecheck`, `build`, `build:check`), and uploaded `coverage/lcov.info` and `coverage/coverage-summary.json` as build artifacts.
- **README Redesign (`README.md`)**:
  - Redesigned `README.md` with accurate status badges, table of contents, structured tables for APIs, configuration options, environment variables, npm scripts, error classes, and runtime compatibility, plus practical examples, testing guidance, development setup, and architecture overview.

### Improved

- **TypeScript Strictness & Serialization Safety (`src/core/shared.ts`, `src/core/`, `src/browser/`, `src/vite/`, `tests/`)**:
  - Resolved type-checked ESLint diagnostics across `src/` and `tests/` by removing unnecessary type assertions, tightening `Array.isArray` and `unknown` narrowing, and typing Vite `readJsonBody` promise rejection cleanly.
  - Added internal `formatUnknownValue()` helper in `src/core/shared.ts` so non-string object payloads passed to `serializeWebSocketPayload()`, `formatSSEEvent()`, OpenAPI path parameter examples, and config validation errors serialize cleanly as JSON instead of `"[object Object]"`.

### Removed

- Removed legacy custom `scripts/lint.mjs` script (fully replaced by ESLint v9 and Prettier).

## [4.1.0] - 2026-12-21

**Release Identity:** Complete Strict TypeScript Migration, Dual ESM/CJS Distribution & 100% Test Coverage

### Added

- **Complete Strict TypeScript Migration (`src/**/*.ts`)**:
  - Migrated all 32 source modules and the entire test suite to strict TypeScript (`strict: true`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`, `isolatedModules`) with zero `@ts-ignore` / `@ts-nocheck` directives and zero runtime dependencies.
  - Published comprehensive type definitions (`.d.ts`), declaration maps (`.d.ts.map`), and JavaScript source maps (`.js.map`) for all public APIs, generics (`FixtureEntry<TReq, TRes>`, `MatchResult<TResBody>`, `MockReplayEngine.findMatch<TResBody>()`), configuration options, and controllers.
- **Dual ESM & CommonJS Build Pipeline (`scripts/build.mjs`, `package.json`)**:
  - Built dual ESM (`dist/esm/`) and CommonJS (`dist/cjs/`) targets with conditional `exports` across all 5 entry points (`.`, `./core`, `./browser`, `./vite`, `./server`) and dual package markers so end users can consume either module format with zero TypeScript setup required.
  - Kept the browser entrypoint (`dist/esm/browser/index.js` & `dist/cjs/browser/index.js`) 100% browser-safe with zero Node.js built-in imports.
- **Runtime Type Guards & Engine/Controller Ergonomics (`src/core/types.ts`, `src/core/engine.ts`, `src/core/store.ts`)**:
  - Added exported runtime type guards: `isFixtureEntry()`, `isFixtureFileSchema()`, and `isRealtimeSessionRecord()`.
  - Added `engine.hasFixture(input, options)` (non-mutating lookup that does not advance sequence cursors) and `engine.exportFixtures()` (exports a serializable `FixtureFileSchema` snapshot including real-time sessions), exposed on both browser and server harness controllers.
  - Added `scenario` filtering to `engine.getFixtures()`, `engine.getFixtureSequence()`, and `FixtureStore.remove()`.
- **Shared Internal Modules (`src/core/shared.ts`, `src/browser/events.ts`)**:
  - Consolidated duplicated deep cloning, plain-object checks, header normalization, JSON-path parsing, regex compilation, structured body parsing, and cross-environment browser event dispatching (`CompatEventRegistry` with `{ once }` support) into focused shared modules.

### Changed

- **Performance & Determinism**:
  - Pre-compiled regex ignore patterns and JSON ignore paths inside `resolveMatchingOptions()` so hot matching paths avoid repeated regex/path recompilation.
  - Eliminated duplicate request sanitization inside `MockReplayEngine.findMatch()` and `record()` via `_computeSignatureFromSafeInput()`.
  - Delegated real-time session sanitization in `RealtimeSessionManager` to `sanitizer.sanitizeRealtimeSession()` to avoid duplicated sanitization logic.
  - Sorted `fixturesDir` directory entries deterministically (`localeCompare`) inside `FixtureStore.loadFromDisk()`.
  - Replaced redundant active-timer set tracking in `RealtimeScheduler` with a single-timer invariant and avoided unnecessary O(n log n) re-sorting on already-ordered event streams in WebSocket/SSE recorders.
  - Exported testable CLI helpers (`runCli`, `parseFlags`, `parseJsonOrFile`, `detectViteProject`, `isCliEntryPoint`, `readPackageVersion`) from `src/cli.ts`.

### Fixed

- **Prototype Chain Integrity**: Fixed custom error classes (`MockReplayConfigError`, `MockReplayMissError`, `MockReplaySequenceExhaustedError`, `MockReplayFixtureError`) with `Object.setPrototypeOf(this, new.target.prototype)` for reliable `instanceof` checks across ESM/CJS boundaries.
- **Matching Rules Validation**: Tightened `assertMatchingRules` in `src/core/config.ts` so object rules must provide a `transform` or `signature` function instead of silently passing empty objects.
- **FixtureStore Input Validation**: Validated non-empty `filePath` in `FixtureStore` constructor, throwing `MockReplayFixtureError` immediately on invalid paths.
- **JSON-RPC Non-RPC Guard**: Hardened `jsonRpcMatcher.buildSignature()` and `explainDiff()` against non-JSON-RPC payloads so invalid direct calls return safe diagnostics instead of dereferencing `undefined`.
- **XHR Synchronous Abort in `loadstart`**: Checked `this._aborted` immediately after dispatching `loadstart` during XHR replay so synchronous `xhr.abort()` cleanly halts replay delivery.
- **Vite Plugin CJS Interop**: Resolved the ESM browser entry path (`dist/esm/browser/index.js`) cleanly even when `mockReplay()` is loaded from CommonJS (`dist/cjs/vite/index.js`).

### Testing & Coverage

- Achieved **100% Statements, 100% Branches, 100% Functions, and 100% Lines** coverage across all 32 source files (enforced via `@vitest/coverage-v8` 100% global thresholds with zero source file exclusions or coverage-ignore pragmas).
- Expanded the test suite to **28 test files (145 tests)** covering unit, integration, end-to-end multi-protocol, real TCP WebSocket/SSE servers, Vite plugin middleware, CLI in-process & subprocess workflows, dual ESM/CJS parity, external strict TypeScript `.d.ts` compilation, and v1–v4 backward compatibility.
- Updated CI linting (`scripts/lint.mjs`) to forbid `@ts-ignore`, `@ts-nocheck`, and coverage-ignore pragmas while enforcing browser-safe module boundaries.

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
