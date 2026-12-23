# Mock & Replay Harness v4.2.0 Release Notes

**Mock & Replay Harness v4.2.0** (`mock-replay-harness`) transforms the library into a complete **application resilience, chaos testing, and visual debugging platform** with a deterministic **Chaos Engineering Engine**, a standalone **DevTools Studio**, and a least-privilege **Manifest V3 Chrome Extension** — while maintaining **zero runtime dependencies**, **zero breaking changes**, dual **ESM & CommonJS** parity across all 8 entry points, and **100% test coverage**.

## What's New in v4.2.0

### 1. Deterministic Chaos Engineering Engine

- **Predefined & Custom Network Profiles**: Simulate `online`, `fast-4g`, `regular-4g`, `3g`, `slow-3g`, `offline`, or custom profiles with configurable request latency, response latency, jitter, timeouts, bandwidth throttling, and intermittent drops.
- **Network Failure Injection**: Inject `disconnect`, `connection-reset`, `abort`, `timeout`, `intermittent`, `dns-failure`, and `random-network` failures globally or scoped to endpoints, methods, and protocols (`MockReplayChaosError`).
- **HTTP Error Injection**: Inject `400`, `401`, `403`, `404`, `408`, `429`, `500`, `502`, `503`, `504`, or custom status codes with custom headers, custom bodies, `probability`, `consecutiveFailures`, and `recoveryAfter` cycles.
- **Malformed Response Simulation**: Simulate `invalid-json`, `empty`, `truncated`, `missing-fields`, `wrong-types`, `unexpected-structure`, `invalid-headers`, and `unexpected-content-type` across REST, JSON-RPC 2.0, GraphQL, WebSocket, and SSE without altering original recordings.
- **Reproducible Seeded Chaos Scenarios**: Deterministic Mulberry32 + FNV-1a PRNG (`SeededRandom`), priority ordering, duration and max execution limits, parallel test isolation, and disabled-by-default safety.

### 2. Standalone DevTools Studio (`mock-replay-harness/devtools`)

- **Authenticated Local Server & CLI**: Launch programmatically via `startDevToolsStudio({ engine, store })`, via CLI (`npx mock-replay-harness studio`), or embedded in Vite (`mockReplay({ devtools: true })`) with cryptographic timing-safe token authentication, origin enforcement, and strict CSP.
- **8 Real, Functional Views**: Dashboard, Recordings Explorer (search, filter, import, export, delete with confirmation), Request/Response Inspector, non-destructive Live Response Editor (JSON validation, diff preview, live override, restore original, guarded permanent save), Chaos Scenario Manager, Network Simulator, Request Comparator (`+added` / `-removed` / `~changed`), and live SSE Activity Monitor.

### 3. Manifest V3 Chrome Extension (`dist/chrome-extension/`)

- **Native Browser Integration**: Automatically detects apps using `mock-replay-harness` (`installHarness({ devtools: true })` / `installDevToolsBridge(engine)`), displays connection state and operating mode in the Popup with quick network profile and chaos scenario toggles, and launches DevTools Studio safely.
- **Dedicated Chrome DevTools Panel (`Mock Replay Harness`)**: Provides the full 8-view visual experience directly inside Chrome Developer Tools over a suspension-resilient MV3 service worker (`chrome.storage.session`) with least-privilege permissions (`activeTab`, `storage` only, localhost-scoped content scripts, zero `<all_urls>`).

## Full Backward Compatibility

**v4.2.0** is a drop-in release with zero breaking changes for v1.x–v4.1.2 consumers, fixture files (`schemaVersion: 1`), public APIs, CLI commands, and Vite/Vitest/Playwright integrations. Chaos and DevTools are disabled by default. See [`MIGRATION.md`](./MIGRATION.md), [`CHANGELOG.md`](./CHANGELOG.md), and the new guides under [`docs/`](./docs/CHAOS_ENGINE.md).

## Install

```bash
npm install -D mock-replay-harness@4.2.0
```
