# Migration Guide

Mock & Replay Harness prioritizes backward compatibility across releases. Existing v1.x, v2.x, v3.x, and v4.x fixture files (`schemaVersion: 1`) and public APIs continue to work seamlessly in **v4.2.0**.

---

## Upgrading from v4.1.2 → v4.2.0

No breaking changes — drop-in minor release introducing the **Chaos Engineering Engine**, **Standalone DevTools Studio**, and **Manifest V3 Chrome Extension**:

- **Chaos Engine (Opt-In, Disabled by Default)**: Pass `chaos: { enabled: true, seed, networkProfile, scenarios }` to `MockReplayEngine`, `installHarness`, `installServerHarness`, `createVitestHarness`, or `attachPlaywrightHarness`, or enable dynamically via `harness.enableChaos()`, `harness.setNetworkProfile("slow-3g")`, and `harness.addChaosScenario(...)`. Existing behavior is 100% unchanged when `chaos.enabled` is `false` (default).
- **Standalone DevTools Studio (`mock-replay-harness/devtools`)**: New subpath export providing `startDevToolsStudio()`, `createDevToolsController()`, `compareResponses()`, `compareRequests()`, `LiveOverrideStore`, and `ActivityMonitor`. Also available via `npx mock-replay-harness studio` or Vite `mockReplay({ devtools: true })`.
- **Browser DevTools Bridge & Chrome Extension**: Opt in with `installHarness({ devtools: true })` or `installDevToolsBridge(engine)` and load the unpacked Manifest V3 extension from `dist/chrome-extension/` (or `extensions/chrome/`).
- **New Error Class**: Added `MockReplayChaosError` (`code: "MOCK_REPLAY_CHAOS_ERROR"`) for injected network failures and simulated timeouts.

---

## Upgrading from v4.1.1 → v4.1.2

No breaking changes for existing `"replay"`, `"record"`, `"auto"`, or `"passthrough"` consumers — drop-in release introducing the Automated Testing Ecosystem:

- **New Subpath Entry Points**: `mock-replay-harness/vitest` (`createVitestHarness`, `setupMockReplay`, `withMockReplay`, `createVitestFixture`, `mockReplayMatchers`, `registerMockReplayMatchers`) and `mock-replay-harness/playwright` (`attachPlaywrightHarness`, `createPlaywrightFixture`, `createPlaywrightInitScript`).
- **Enhanced `"strict"` Mode**: Previously documented as an alias for `"replay"`, `"strict"` mode now enforces full deterministic strictness via `MockReplayStrictError` (failing on missing fixtures, request mismatches, sequence exhaustion by default, invalid responses, and unrecorded real-time streams). Existing `"replay"` mode behavior (`MockReplayMissError`, `MockReplaySequenceExhaustedError`, `onExhausted: "repeat-last"`) is 100% unchanged.
- **Node.js `node:http`/`node:https` & Real-Time Support**: Opt-in `installNodeHttpHarness()` / `installServerHarness({ interceptNodeHttp: true })` and pure-Node `replayRealtimeInNode()` work directly in Node.js 18–24 with zero browser dependencies.
- **Stable Error `.code` Properties**: Added `readonly code` to all custom error classes (`MOCK_REPLAY_CONFIG_ERROR`, `MOCK_REPLAY_MISS`, `MOCK_REPLAY_SEQUENCE_EXHAUSTED`, `MOCK_REPLAY_FIXTURE_ERROR`, `MOCK_REPLAY_STRICT_ERROR`, `MOCK_REPLAY_ASSERTION_ERROR`).

---

## Upgrading from v4.1.0 → v4.1.1

No breaking changes — drop-in patch release upgrading repository developer tooling (ESLint v9, Prettier, EditorConfig, Husky, `lint-staged`, Commitlint), GitHub Actions CI workflows, community/contributor templates, and redesigned documentation, while improving JSON serialization of non-string object inputs in `serializeWebSocketPayload()` and `formatSSEEvent()`.

---

## Upgrading from v4.0.2 → v4.1.0 (TypeScript Migration & Dual ESM/CJS)

### Compatibility Summary

- **Drop-in minor upgrade with zero breaking changes** for all existing v1.x–v4.0.x consumers, fixture files, Vite configs, browser harnesses, server harnesses, and CLI commands.
- **Dual ESM & CommonJS**: Both `import { mockReplay } from "mock-replay-harness"` (ESM) and `const { mockReplay } = require("mock-replay-harness")` (CommonJS) are now natively supported across all entry points (`.`, `./core`, `./browser`, `./vite`, `./server`).
- **Built-in TypeScript Declarations**: Bundled `.d.ts` files and declaration maps provide full IntelliSense and strict type checking automatically — no `@types/mock-replay-harness` package is needed and no TypeScript compiler is required for JS consumers.
- **New Optional APIs**:
  - Runtime type guards: `isFixtureEntry()`, `isFixtureFileSchema()`, `isRealtimeSessionRecord()`.
  - Non-mutating fixture existence check: `engine.hasFixture(req, opts)` / `harness.hasFixture(req, opts)`.
  - Snapshot export: `engine.exportFixtures()` / `harness.exportFixtures()`.
  - Scenario filtering on `getFixtures({ scenario })`, `getFixtureSequence(sig, { scenario })`, and `store.remove(sig, { scenario })`.
- **Minor Validation Tightening**:
  - Object entries in `matching.rules` must specify at least a `transform` or `signature` function (previously `{}` was accepted silently as a no-op).
  - `new FixtureStore("")` now throws `MockReplayFixtureError` immediately instead of silently resolving `process.cwd()`.

---

## Upgrading from v4.0.1 → v4.0.2

No breaking changes — drop-in patch release adding automated GitHub Packages publishing and CI workflow updates.

---

## Upgrading from v4.0.0 → v4.0.1

No breaking changes — drop-in patch upgrade improving Node.js 18/20 and Vite 4/5/6 test and CI compatibility.

---

## Upgrading from v3.0.0 → v4.0.0 (Real-Time Communication & Effortless DX)

### Compatibility Summary

- **Existing HTTP fixtures (REST, JSON-RPC, GraphQL)**: 100% compatible with no changes required. Real-time sessions are stored under an optional top-level `realtimeSessions` array in the same fixture file.
- **Native APIs**: `WebSocket` and `EventSource` interception is enabled automatically in `installHarness()` and `mockReplay()`, while `passthrough` mode returns native `WebSocket` and `EventSource` instances completely untouched.
- **Vite HMR Safety**: The Vite plugin automatically excludes `"vite-hmr"` WebSocket subprotocols so Vite Hot Module Replacement continues functioning normally.

### New Simplified Vite Entry Point

You can now import `mockReplay` directly from `mock-replay-harness` and pass `fixturesDir`:

```js
// Before (v2.x / v3.0.0) — still fully supported!
import { mockReplayVitePlugin } from "mock-replay-harness/vite";
mockReplayVitePlugin({
  mode: process.env.MOCK_REPLAY_MODE || "replay",
  fixtureFile: "fixtures/mock-replay-session.json"
});

// Recommended in v4.0.0
import { mockReplay } from "mock-replay-harness";
mockReplay({
  mode: "auto",
  fixturesDir: "./fixtures"
});
```

> Note: `mockReplayVitePlugin` and `mockReplayHarness` remain exported as backward-compatible aliases (defaulting to `mode: "replay"` when `mode` is omitted), while `mockReplay()` defaults to `mode: "auto"` when `mode` and `MOCK_REPLAY_MODE` are both omitted.

### Opting Out of Real-Time Interception

If a test suite or app only wants HTTP interception:

```js
installHarness({
  mode: "replay",
  fixtures,
  realtime: false // or { websocket: false, sse: false }
});
```

### Cleaning Up Real-Time Timers in Tests

Always call `harness.uninstall()` (or `harness.stopAllRealtime()`) in `afterEach` so long-running WebSocket/SSE replay timers are immediately cancelled.

---

## Upgrading from v2.x → v3.0.0 (Multi-Protocol Support: JSON-RPC 2.0 & GraphQL)

### Compatibility Summary

- **REST / Fetch / XHR**: Unchanged signatures (`GET::/api/users::null`, etc.) and identical matching behavior.
- **Auto-Detection**: JSON-RPC 2.0 and GraphQL protocol matchers are enabled by default and only activate on structurally valid JSON-RPC 2.0 (`jsonrpc: "2.0"` + string `method`) or valid GraphQL documents. Plain REST bodies such as `{ query: "books" }` remain matched as REST.
- **If you previously recorded JSON-RPC or GraphQL calls as raw REST fixtures in v2.x**:
  - Re-record them in v3.0.0 to benefit from dynamic JSON-RPC ID syncing, GraphQL formatting insensitivity, and batch resolution — **or** disable the protocol matcher to keep legacy raw-body REST signatures:

```js
installHarness({
  mode: "replay",
  fixtures: legacyV2Fixtures,
  protocols: {
    jsonRpc: false,
    graphql: false
  }
});
```

### Stricter Mode Validation in Vite Plugin

In v2.x, passing an unrecognized `mode` string to `mockReplayVitePlugin()` silently fell back to `"replay"`. In v3.0.0+/v4.0.0, invalid `mode` values (whether in options or `MOCK_REPLAY_MODE`) throw `MockReplayConfigError` immediately with clear guidance.

---

## Upgrading from v1.x → v2.0.0

Mock & Replay Harness **v2.0.0** preserved the v1.x core architecture, fixture file format (`schemaVersion: 1`), and public APIs while adding Smart Request Matching, Stateful Replay Sessions, Request Sequencing & Polling, and Automatic Secret Sanitization.

### Compatibility Summary

- **Existing v1.x fixture files**: Fully compatible with no manual conversion required.
- **Existing v1.x top-level options** (`ignoreFields`, `ignoreQueryParams`, `matchHeaders`, `redactKeys`): Still accepted and automatically mapped into the modular configuration.
- **Existing exports** (`MockReplayEngine`, `FixtureStore`, `installHarness`, `installFetchHarness`, `installXHRHarness`, `mockReplayVitePlugin`, `buildRequestSignature`, `normalizeUrl`, `scrubObject`, `MockReplayMissError`): All preserved.

### Notable Behavioral Changes in v2.0.0

1. **Sequencing enabled by default**: `sequencing.enabled` defaults to `true` (with `onExhausted: "repeat-last"`). To restore v1.x single-entry overwrite behavior, set `sequencing: { enabled: false }`.
2. **Stricter secret sanitization**: Redacts secrets across headers, bodies, JSON strings, URL query parameters, embedded Bearer/Basic/JWT tokens, and request signatures.
3. **Eager configuration validation**: Invalid option values throw `MockReplayConfigError` immediately.
4. **Resetting session state between tests**: Call `harness.resetSession()` in `afterEach()` for deterministic stateful test runs.
