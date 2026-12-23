# Mock & Replay Harness v4.1.2 Release Notes

**Mock & Replay Harness v4.1.2** (`mock-replay-harness`) delivers a complete **Automated Testing Ecosystem** with first-class **Vitest** and **Playwright E2E** integrations, deterministic **Strict Mode** enforcement, standalone **Node.js** `node:http`/`node:https` and real-time replay support, and **CI/CD parallel test isolation** — while maintaining **zero runtime dependencies**, **zero breaking changes**, dual **ESM & CommonJS** parity, and **100% test coverage**.

## What's New in v4.1.2

### 1. First-Class Vitest Integration (`mock-replay-harness/vitest`)

- **Seamless Lifecycle APIs**: Added `createVitestHarness()`, `setupMockReplay()` (suite-level `beforeEach`/`afterEach` hooks), `withMockReplay()` (scoped async test helper), and `createVitestFixture()` (native Vitest `test.extend()` fixture factory).
- **Multi-Protocol & Real-Time Support**: Record, replay, and verify REST, JSON-RPC 2.0, GraphQL, WebSocket, and SSE interactions directly in Node.js or DOM (`happy-dom` / `jsdom`) Vitest suites with automatic `"instant"` real-time timing.
- **Reusable Assertions & Custom Matchers**: Added `assertRequested()`, `assertNotRequested()`, `assertRequestCount()`, `assertNoMisses()`, `assertNoStrictViolations()`, `assertAllFixturesUsed()`, `assertStrict()`, `assertRealtimeReplayed()`, `getTestSummary()`, `formatTestSummary()`, and `registerMockReplayMatchers(expect)` (`toHaveReplayed`, `toHaveRequested`, `toHaveNoMissedRequests`, `toHaveNoStrictViolations`, `toHaveUsedAllFixtures`, `toHaveReplayedRealtime`).

### 2. First-Class Playwright E2E Integration (`mock-replay-harness/playwright`)

- **Zero-Dependency Playwright Adapter**: Added `attachPlaywrightHarness()`, `createPlaywrightFixture()` (supporting `"page"` and `"context"` targets with automatic `testInfo` parallel-worker isolation), and `createPlaywrightInitScript()`.
- **Full Browser + Node.js E2E Interception**: Routes browser HTTP (REST, JSON-RPC 2.0, GraphQL), SSE (`text/event-stream`), and WebSocket (`routeWebSocket()` text + binary frames) deterministically offline, with optional hybrid Node.js `fetch` and `node:http`/`node:https` interception sharing one unified engine.

### 3. First-Class Strict Mode (`MockReplayStrictError`)

- **Immediate Deterministic Failures**: `mode: "strict"` (or `strict: true | StrictModeOptions`) fails immediately on missing recordings (`missing-fixture`), payload/query/header drift (`request-mismatch` with closest-fixture diffs), sequence exhaustion (`sequence-exhausted`), invalid or contract-failing responses (`response-mismatch`), unrecorded WebSocket/SSE streams (`realtime-miss`), blocked passthrough (`passthrough-blocked`), and unused fixtures (`unused-fixture`).
- **Stable Error Codes**: All custom error classes expose stable `readonly code` identifiers (`MOCK_REPLAY_STRICT_ERROR`, `MOCK_REPLAY_ASSERTION_ERROR`, `MOCK_REPLAY_MISS`, `MOCK_REPLAY_SEQUENCE_EXHAUSTED`, `MOCK_REPLAY_CONFIG_ERROR`, `MOCK_REPLAY_FIXTURE_ERROR`).

### 4. Pure Node.js Environment Support (`mock-replay-harness/server`)

- **Native `node:http` & `node:https` Interception**: Added `installNodeHttpHarness()` (and `installServerHarness({ interceptNodeHttp: true })`) for deterministic recording and replay of Node HTTP clients without browser globals.
- **Browser-Free Real-Time Replay**: Added `replayRealtimeInNode()`, `createNodeFetchEventSourceClass()`, and `createNodeReplayWebSocketClass()` so WebSocket and SSE streams replay cleanly in pure Node.js 18–24 CI environments.

### 5. CI/CD Readiness & Parallel Isolation

- **CI-Safe Defaults**: `isCIEnvironment()` and `resolveTestMode()` automatically enforce `"strict"` mode in CI, disallow accidental live `"record"` runs, and open fixture stores read-only.
- **Parallel Execution Safety**: `resolveTestFixturePath()` and `createIsolatedSessionId()` prevent fixture file collisions and shared-state interference across parallel Vitest threads and sharded Playwright workers.
- **Practical Examples & CI Templates**: Added verified examples in [`examples/vitest-testing/`](./examples/vitest-testing/README.md) and [`examples/playwright-e2e/`](./examples/playwright-e2e/README.md) plus copy-paste CI templates in [`examples/ci-cd/`](./examples/ci-cd/README.md) (GitHub Actions, GitLab CI, CircleCI, Azure Pipelines).

## Full Backward Compatibility

**v4.1.2** is a drop-in release with zero breaking changes for v1.x–v4.1.1 consumers, fixture files (`schemaVersion: 1`), public APIs, CLI commands, and Vite plugin configurations. See [`MIGRATION.md`](./MIGRATION.md) and [`CHANGELOG.md`](./CHANGELOG.md) for full details.

## Install

```bash
npm install -D mock-replay-harness@4.1.2
```
