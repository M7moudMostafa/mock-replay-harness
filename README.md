# Mock & Replay Harness

[![CI](https://github.com/M7moudMostafa/mock-replay-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/M7moudMostafa/mock-replay-harness/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/mock-replay-harness.svg)](https://www.npmjs.com/package/mock-replay-harness)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org/)
[![Dependencies: Zero](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

**Mock & Replay Harness** is a deterministic, strict TypeScript, zero-runtime-dependency recording, replay, **Chaos Engineering**, and **Visual DevTools** platform for **REST (`fetch` & `XMLHttpRequest`)**, **JSON-RPC 2.0**, **GraphQL**, **WebSockets**, and **Server-Sent Events (SSE)**. Record real backend traffic once, simulate network failures and malformed responses deterministically, inspect and override responses visually in DevTools Studio or Chrome DevTools, and develop or test completely offline.

---

## Table of Contents

- [Key Features](#key-features)
- [Installation](#installation)
- [Quick Start](#quick-start)
- [Basic Usage](#basic-usage)
- [Advanced Usage](#advanced-usage)
- [TypeScript Support](#typescript-support)
- [API Reference](#api-reference)
- [Configuration Options](#configuration-options)
- [Practical Examples](#practical-examples)
- [Error Handling](#error-handling)
- [Testing](#testing)
- [Development Setup](#development-setup)
- [Available npm Scripts](#available-npm-scripts)
- [Browser and Runtime Compatibility](#browser-and-runtime-compatibility)
- [Project Architecture](#project-architecture)
- [Contributing](#contributing)
- [Code of Conduct](#code-of-conduct)
- [License](#license)
- [Changelog and Release Notes](#changelog-and-release-notes)

---

## Key Features

- **Multi-Protocol HTTP Engine**: Native auto-detection and deterministic matching for **REST** (`fetch` and `XMLHttpRequest`), **JSON-RPC 2.0** (single calls, notifications, errors, dynamic `id` syncing, and batch resolution), and **GraphQL** (queries, mutations, anonymous operations, batches, GET requests, `application/graphql`, and persisted queries).
- **Real-Time Stream Recording & Replay**: Intercepts `WebSocket` (text and binary `ArrayBuffer` / `TypedArray` / `Blob` frames, optional `syncOutgoing`) and `EventSource` SSE streams (unnamed and custom named events, `lastEventId`, error and reconnect lifecycles).
- **Time-Aware Deterministic Scheduler**: Replays WebSocket and SSE recordings via `RealtimeScheduler` in `realtime` (1x), `accelerated` (`speed` multiplier), or `instant` (0ms) modes with `pause()`, `resume()`, `step()`, `advanceBy(ms)`, and `maxDelayMs` controls.
- **Smart Request Matching & Diagnostics**: Deterministic URL/query/JSON normalization, `ignorePaths`, opt-in `ignoreUuids` / `ignoreTimestamps` / `ignoreNonces` / `ignorePatterns`, pluggable custom protocol matchers (`protocols.custom`), custom matching rules (`matching.rules`), and actionable closest-fixture diffs on replay misses.
- **Stateful Sessions, Sequencing & Named Scenarios**: Isolated replay sessions, ordered polling sequence playback (`repeat-last`, `cycle`, `error`, `fallback`), named scenarios (`default`, `empty`, `error`), and contract-first seeding / OpenAPI 3.x & Swagger 2.0 import.
- **Automatic Secret Sanitization**: Redacts sensitive headers, request/response body fields, query parameters, JWT/Bearer/Basic credentials, and custom regex patterns before persistence without mutating live traffic.
- **Strict TypeScript & Dual ESM/CJS Distribution**: Compiled ESM (`dist/esm`) and CommonJS (`dist/cjs`) outputs with `.d.ts` declarations, source maps, generics, runtime type guards, a browser-safe entrypoint (zero Node.js built-ins), and **zero runtime dependencies**.
- **Chaos Engineering & Edge Case Simulation**: Predefined (`online`, `fast-4g`, `regular-4g`, `3g`, `slow-3g`, `offline`) and custom network profiles, 7 network failure modes (`disconnect`, `connection-reset`, `abort`, `timeout`, `intermittent`, `dns-failure`, `random-network`), configurable HTTP errors (`400`–`504` with `consecutiveFailures` & `recoveryAfter`), 8 malformed response modes across REST/JSON-RPC/GraphQL/WS/SSE, prioritized chaos scenarios, and seeded PRNG reproducibility — disabled by default. See [`docs/CHAOS_ENGINE.md`](./docs/CHAOS_ENGINE.md).
- **Visual DevTools Studio & Manifest V3 Chrome Extension**: Standalone token-authenticated DevTools Studio (`mock-replay-harness/devtools` & `npx mock-replay-harness studio`), opt-in Vite embedded Studio (`devtools: true`), and a least-privilege Manifest V3 Chrome Extension (`dist/chrome-extension/`) with a native **`Mock Replay Harness`** Chrome DevTools panel featuring Dashboard, Recordings Explorer, Request/Response Inspector, non-destructive Live Response Editor, Chaos Scenario Manager, Network Simulator, Request Comparator, and Activity Monitor. See [`docs/DEVTOOLS_STUDIO.md`](./docs/DEVTOOLS_STUDIO.md), [`docs/CHROME_EXTENSION.md`](./docs/CHROME_EXTENSION.md), and [`docs/SECURITY.md`](./docs/SECURITY.md).
- **First-Class Testing & Framework Integrations**: Native **Vitest** (`mock-replay-harness/vitest`), **Playwright E2E** (`mock-replay-harness/playwright`), **Strict Mode** enforcement (`MockReplayStrictError`), pure **Node.js** `fetch` / `node:http` / `node:https` / WebSocket / SSE support (`mock-replay-harness/server`), Vite dev-server plugin (`mock-replay-harness/vite`), browser harness (`mock-replay-harness/browser`), DevTools Studio (`mock-replay-harness/devtools`), and the `mock-replay-harness` CLI.

---

## Installation

```bash
npm install -D mock-replay-harness
```

- Requires **Node.js `>= 18.0.0`**.
- **Vite (`>= 4.0.0`)**, **Vitest (`>= 1.0.0`)**, and **Playwright (`@playwright/test >= 1.40.0`)** are optional peer dependencies required only when using their respective integrations.
- **TypeScript declarations (`.d.ts`) are bundled** — consumers do not need `typescript` or a separate `@types/*` package.
- **Zero runtime dependencies**.

---

## Quick Start

### Option 1: Interactive CLI Setup

```bash
npx mock-replay-harness init
```

`init` detects Vite projects automatically, creates `./fixtures` with a starter fixture, generates a sample `mock-replay.config.js` without overwriting existing files, and prints exact integration instructions.

### Option 2: Vite Plugin (`vite.config.ts`)

```ts
import { defineConfig } from "vite";
import { mockReplay } from "mock-replay-harness";

export default defineConfig({
  plugins: [
    mockReplay({
      mode: "auto",
      fixturesDir: "./fixtures"
    })
  ]
});
```

Start your dev server with `npm run dev`. When `mode` is omitted or delegates to `MOCK_REPLAY_MODE`, switch modes without modifying config files:

```bash
MOCK_REPLAY_MODE=record npm run dev
MOCK_REPLAY_MODE=replay npm run dev
MOCK_REPLAY_MODE=auto npm run dev
MOCK_REPLAY_MODE=passthrough npm run dev
```

---

## Basic Usage

### Record and Replay Modes

| Mode            | Behavior                                                                                                                                                                                                                                       |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"record"`      | Forwards HTTP requests and real-time connections to the live backend and persists sanitized fixtures and sessions.                                                                                                                             |
| `"replay"`      | Serves exclusively from saved fixtures and real-time sessions with zero live network traffic. Throws `MockReplayMissError` on HTTP misses.                                                                                                     |
| `"auto"`        | Replays matching fixtures/sessions when present; transparently records missing ones against the live backend.                                                                                                                                  |
| `"passthrough"` | Completely bypasses interception and passes native `fetch`, `XMLHttpRequest`, `WebSocket`, and `EventSource` straight through.                                                                                                                 |
| `"strict"`      | Deterministic strict replay mode: immediately fails with `MockReplayStrictError` on missing recordings, request mismatches, sequence exhaustion, invalid responses, real-time misses, and (optionally) blocked passthrough or unused fixtures. |

### Browser Harness (`mock-replay-harness/browser`)

```ts
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "replay",
  fixtures: recordedFixtures,
  realtimeSessions: recordedRealtimeSessions,
  realtime: { timing: "instant" }
});

// REST, JSON-RPC 2.0, GraphQL, WebSocket, and EventSource now replay offline
const response = await fetch("/api/users");
const data = await response.json();

// Switch modes at runtime if needed
harness.setMode("record");

// Clean up timers and restore native globals when finished
harness.uninstall();
```

### Node.js / Next.js Server Harness (`mock-replay-harness/server`)

```ts
import { installServerHarness } from "mock-replay-harness/server";
import type { MockReplayMode } from "mock-replay-harness";

const harness = installServerHarness({
  mode: (process.env.MOCK_REPLAY_MODE as MockReplayMode | undefined) ?? "auto",
  fixturesDir: "./fixtures",
  include: ["https://api.example.com"],
  interceptNodeHttp: true, // Also intercept node:http & node:https clients
  interceptWebSocket: true, // Offline WS replay in pure Node.js without browser globals
  interceptSSE: true // Recording & offline SSE replay in pure Node.js
});

// Reload fixtures from disk at any time
harness.reloadFixtures();
```

### Vitest Integration (`mock-replay-harness/vitest`)

```ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerMockReplayMatchers, setupMockReplay } from "mock-replay-harness/vitest";

registerMockReplayMatchers(expect);

describe("Orders API", () => {
  const mock = setupMockReplay({
    hooks: { beforeEach, afterEach },
    fixturesDir: "./fixtures/orders",
    mode: "strict",
    strict: { failOnUnusedFixtures: true }
  });

  it("replays REST, GraphQL, JSON-RPC, WS & SSE offline with strict verification", async () => {
    const res = await fetch("https://api.example.com/orders");
    expect(res.status).toBe(200);
    mock.assertRequested({ method: "GET", url: "/orders" }, { times: 1 });
    mock.assertNoStrictViolations();
  });
});
```

Also supports Vitest's `test.extend({ mockReplay: createVitestFixture(...) })` fixture API, scoped `withMockReplay(options, fn)` callbacks, and standalone `createVitestHarness(options)`.

### Playwright E2E Integration (`mock-replay-harness/playwright`)

```ts
// e2e/fixtures.ts
import { test as base } from "@playwright/test";
import { createPlaywrightFixture } from "mock-replay-harness/playwright";

export const test = base.extend({
  mockReplay: createPlaywrightFixture({
    fixturesDir: "./fixtures/e2e",
    include: ["/api", "/graphql", "/rpc", "/events", "/ws"]
  })
});
```

```ts
// e2e/checkout.spec.ts
import { expect, test } from "./fixtures";

test("completes checkout completely offline", async ({ page, mockReplay }) => {
  await page.goto("http://localhost:5173/checkout");
  await page.getByRole("button", { name: "Place Order" }).click();
  await expect(page.getByText("Order confirmed")).toBeVisible();
  mockReplay.assertRequested({ method: "POST", url: "/api/checkout" }, { times: 1 });
});
```

In CI (`CI=true`), both `mock-replay-harness/vitest` and `mock-replay-harness/playwright` automatically enforce `"strict"` mode, disallow accidental live recording, open fixture stores read-only, isolate per-test fixture paths for parallel workers, and run real-time streams in `"instant"` timing mode.

### CLI Workflow

```bash
# Seed a fixture before the backend exists
npx mock-replay-harness seed GET /api/users --body '{"users":[]}' --scenario empty

# Import endpoints from an OpenAPI 3.x / Swagger 2.0 JSON file
npx mock-replay-harness import-openapi ./openapi.json --file fixtures/mock-replay-session.json

# Inspect, check stats, validate, or clear recorded fixtures
npx mock-replay-harness inspect fixtures/mock-replay-session.json
npx mock-replay-harness stats fixtures/mock-replay-session.json
npx mock-replay-harness validate fixtures/mock-replay-session.json
npx mock-replay-harness clear fixtures/mock-replay-session.json
```

---

## Advanced Usage

### JSON-RPC 2.0

JSON-RPC 2.0 payloads (`{ jsonrpc: "2.0", method, params?, id? }` and batch arrays) are detected automatically on shared endpoints:

- Matches by `method` and normalized `params` while ignoring dynamic request `id`s by default (`protocols.jsonRpc.ignoreId: true`).
- Rewrites replayed response `id`s to match the incoming request `id` (including falsy `id: 0`, strings, and `null`) without mutating stored fixtures.
- Preserves notifications (no `id`) and JSON-RPC error responses verbatim.
- Composes batch responses from individually recorded method fixtures when no direct batch fixture exists (`resolveBatchFromIndividual: true`).

```ts
const res = await fetch("/rpc", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    method: "getDeviceInfo",
    params: { unit: "tv-1" },
    id: "req-42"
  })
});
// Replays stored fixture with response.id synchronized to "req-42"
```

### GraphQL

GraphQL requests are detected via `POST` JSON, `POST` `Content-Type: application/graphql`, `GET` query params, batch arrays, and Apollo Persisted Queries (`extensions.persistedQuery`) using a built-in zero-dependency GraphQL lexer/parser:

- Matches by `operationType`, `operationName`, normalized `variables`, and canonical query structure (for anonymous operations or `matchQuery: "always"`).
- Ignores whitespace, indentation, optional commas, and `# comments` while preserving string literals and block strings.
- Avoids misclassifying plain REST bodies such as `{ query: "books" }`.

```ts
const res = await fetch("/graphql", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    query: `
      # comments and formatting differences are ignored
      query GetMovies($genre: String) {
        movies(genre: $genre) { id, title }
      }
    `,
    variables: { genre: "sci-fi" }
  })
});
```

### WebSockets & Server-Sent Events (SSE)

`installHarness()` automatically intercepts both `WebSocket` and `EventSource`. You can also install them individually:

```ts
import { installWebSocketHarness, installSSEHarness } from "mock-replay-harness/browser";

const uninstallWs = installWebSocketHarness({
  mode: "replay",
  realtimeSessions: recordedSessions,
  realtime: {
    timing: "accelerated",
    speed: 5,
    websocket: { syncOutgoing: true }
  }
});

const ws = new WebSocket("ws://localhost:8080/chat", ["chat.v1"]);
ws.binaryType = "arraybuffer";
ws.onmessage = (event) => {
  // Receives recorded text or decoded ArrayBuffer/Blob frames in exact sequence order
  console.log(event.data);
};

const uninstallSse = installSSEHarness({
  mode: "replay",
  realtimeSessions: recordedSessions,
  realtime: { timing: "instant" }
});

const es = new EventSource("/api/events");
es.addEventListener("stock-tick", (ev) => {
  console.log(ev.data, (ev as MessageEvent).lastEventId);
});

// Clean up timers and restore native globals
uninstallWs();
uninstallSse();
```

### Time-Aware Replay Engine (`RealtimeScheduler`)

| Timing Mode          | Configuration                          | Behavior                                                                |
| -------------------- | -------------------------------------- | ----------------------------------------------------------------------- |
| Real-time            | `{ timing: "realtime", speed: 1 }`     | Preserves original recorded intervals between events.                   |
| Accelerated / Slowed | `{ timing: "accelerated", speed: 10 }` | Scales intervals by `1 / speed` (`10` = 10x faster; `0.5` = 2x slower). |
| Instant              | `{ timing: "instant" }`                | Dispatches events immediately in strict deterministic FIFO order.       |
| Delay Capping        | `{ maxDelayMs: 250 }`                  | Caps long idle gaps between recorded events without altering ordering.  |

```ts
harness.setReplaySpeed(10);

const [connection] = harness.getActiveConnections();
connection.scheduler?.pause();
connection.scheduler?.step();
connection.scheduler?.advanceBy(500);
connection.scheduler?.resume();
connection.scheduler?.stop();
```

### Custom Matchers & Matching Rules

Extend matching with custom normalization rules (`matching.rules`) or domain-specific protocol matchers (`protocols.custom` / `engine.registerProtocol()`):

```ts
import { MockReplayEngine, type CustomProtocolMatcher } from "mock-replay-harness";

const trpcMatcher: CustomProtocolMatcher = {
  name: "trpc",
  detect: (req) => req.url.includes("/trpc/"),
  buildSignature: (req) =>
    `TRPC::${req.url.split("/trpc/")[1]}::${JSON.stringify(req.body ?? null)}`,
  formatLabel: (req) => `tRPC: ${req.url.split("/trpc/")[1]}`,
  explainDiff: (incoming, candidate) => [
    `diff between ${incoming.url} and ${candidate.request.url}`
  ]
};

const engine = new MockReplayEngine({
  mode: "replay",
  matching: {
    rules: [
      {
        match: (req) => /\/v\d+\//.test(req.url),
        transform: (req) => ({ ...req, url: req.url.replace(/\/v\d+\//, "/vN/") })
      }
    ]
  },
  protocols: {
    custom: [trpcMatcher]
  }
});
```

### Strict Mode & Automated Verification

Strict mode (`mode: "strict"` or `strict: true | StrictModeOptions`) enforces fully deterministic replay for automated tests and CI pipelines:

- **Missing Recordings (`missing-fixture`)**: Fails immediately with `MockReplayStrictError` when an endpoint has never been recorded.
- **Request Mismatches (`request-mismatch`)**: Detects when a route or operation IS recorded but incoming query params, body fields, variables, or headers drifted, surfacing exact closest-fixture diffs.
- **Unexpected Requests & Sequence Exhaustion (`sequence-exhausted` / `passthrough-blocked`)**: Defaults `sequencing.onExhausted` to `"error"` so extra unexpected calls fail immediately instead of repeating the last response, and optionally blocks unintercepted external passthrough (`blockPassthrough: true`).
- **Response Integrity & Contract Validation (`response-mismatch`)**: Verifies valid HTTP status codes (`100`–`599`), valid JSON payloads for JSON content types, and optional custom `strict.validateMatch(request, entry)` assertions.
- **Real-Time Misses & Unused Fixtures (`realtime-miss` / `unused-fixture`)**: Fails on unrecorded WebSocket/SSE connections and optionally verifies every recorded fixture was exercised (`failOnUnusedFixtures: true` / `assertStrict()`).

```ts
import { MockReplayStrictError } from "mock-replay-harness";
import { withMockReplay } from "mock-replay-harness/vitest";

await withMockReplay(
  {
    mode: "strict",
    fixtures: recordedFixtures,
    strict: {
      blockPassthrough: true,
      failOnUnusedFixtures: true,
      validateMatch: (_req, entry) =>
        entry.response.status < 500 || {
          valid: false,
          reason: "Unexpected 5xx response in fixture",
          expected: "< 500",
          actual: entry.response.status
        }
    }
  },
  async (harness) => {
    const res = await fetch("https://api.example.com/users");
    expect(res.status).toBe(200);
    harness.assertStrict();
  }
);
```

### Node.js Programmatic & `node:http` / `node:https` Support

Use `installNodeHttpHarness()` (or `installServerHarness({ interceptNodeHttp: true })`) to record and replay Node HTTP clients (`http.request`, `http.get`, `https.request`, `https.get`, Axios, Got, etc.), and `replayRealtimeInNode()` to replay recorded WebSocket and SSE streams directly in Node.js without any browser globals:

```ts
import http from "node:http";
import { MockReplayEngine } from "mock-replay-harness";
import { installNodeHttpHarness, replayRealtimeInNode } from "mock-replay-harness/server";

const engine = new MockReplayEngine({ mode: "strict", fixtures, realtimeSessions });
const uninstall = installNodeHttpHarness(engine);

try {
  // http.get / https.request now replay deterministically offline
  http.get("http://api.example.com/health", (res) => {
    console.log(res.statusCode);
  });

  // Replay recorded WS/SSE streams without WebSocket/EventSource globals
  const replay = replayRealtimeInNode(engine, "websocket", "ws://api.example.com/live");
  const events = await replay.done;
  console.log(events.length);
} finally {
  uninstall();
}
```

### Stateful Sessions, Sequencing & Named Scenarios

```ts
const sessionA = harness.createSession("user-a");
const sessionB = harness.createSession("user-b");

// Independent polling cursors per session
sessionA.findMatch({ method: "GET", url: "/api/jobs/123/status" });
sessionB.findMatch({ method: "GET", url: "/api/jobs/123/status" });

// Switch active scenario at runtime ("default", "empty", "error", etc.)
harness.setScenario("empty");
```

---

## TypeScript Support

`mock-replay-harness` is authored in strict TypeScript (`strict: true`) and ships dual **ESM + CommonJS** packages with bundled `.d.ts` declarations, `.d.ts.map` declaration maps, and `.js.map` source maps.

### ESM & CommonJS Imports

```ts
// ESM (TypeScript / Node ESM / Vite / Bundlers)
import {
  MockReplayEngine,
  mockReplay,
  isFixtureFileSchema,
  type MockReplayEngineOptions
} from "mock-replay-harness";
import { installHarness } from "mock-replay-harness/browser";
import { installServerHarness } from "mock-replay-harness/server";
```

```js
// CommonJS (Node.js require)
const { MockReplayEngine, mockReplay } = require("mock-replay-harness");
const { installServerHarness } = require("mock-replay-harness/server");
```

### Generics & Runtime Type Guards

```ts
import {
  MockReplayEngine,
  isFixtureFileSchema,
  type MockReplayEngineOptions
} from "mock-replay-harness";

interface UsersResponse {
  users: Array<{ id: number; name: string }>;
}

const options: MockReplayEngineOptions = {
  mode: "replay",
  matching: { ignoreQueryParams: ["_t"], ignoreUuids: true }
};

const engine = new MockReplayEngine(options);
const raw: unknown = JSON.parse(serializedFixtureJson);

if (isFixtureFileSchema(raw)) {
  engine.loadFixtures(raw);
}

if (engine.hasFixture({ method: "GET", url: "/api/users" })) {
  const match = engine.findMatch<UsersResponse>({ method: "GET", url: "/api/users" });
  console.log(match.entry?.response.body.users);
}

const snapshot = engine.exportFixtures();
```

> **TypeScript `tsconfig.json` note**: Use `"moduleResolution": "NodeNext"`, `"Node16"`, or `"Bundler"` to resolve all subpath exports (`mock-replay-harness/browser`, `mock-replay-harness/server`, `mock-replay-harness/vite`, `mock-replay-harness/vitest`, `mock-replay-harness/playwright`, `mock-replay-harness/devtools`, `mock-replay-harness/core`).

---

## API Reference

### Package Entry Points

| Entry Point                      | Target Environment                                     | Primary Exports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mock-replay-harness`            | Node.js / Full (browser condition maps to `./browser`) | `mockReplay`, `MockReplayEngine`, `FixtureStore`, `installHarness`, `installServerHarness`, `installNodeHttpHarness`, `createVitestHarness`, `setupMockReplay`, `withMockReplay`, `attachPlaywrightHarness`, `createPlaywrightFixture`, assertions, CI helpers, type guards, error classes, all types                                                                                                                                                                                                                                                                                               |
| `mock-replay-harness/browser`    | Browser-safe (0 Node built-ins)                        | `installHarness`, `installFetchHarness`, `installXHRHarness`, `installWebSocketHarness`, `installSSEHarness`, `MockReplayEngine`, `RealtimeScheduler`, protocol matchers, sanitizer, strict helpers, browser-safe assertions & CI helpers, error classes                                                                                                                                                                                                                                                                                                                                            |
| `mock-replay-harness/vitest`     | Node.js / DOM (Vitest)                                 | `createVitestHarness`, `setupMockReplay`, `withMockReplay`, `createVitestFixture`, `mockReplayMatchers`, `registerMockReplayMatchers`, assertion helpers, CI & isolation helpers, `MockReplayStrictError`, `MockReplayAssertionError`                                                                                                                                                                                                                                                                                                                                                               |
| `mock-replay-harness/playwright` | Node.js (Playwright E2E)                               | `attachPlaywrightHarness`, `createPlaywrightFixture`, `createPlaywrightInitScript`, assertion helpers, CI & isolation helpers, `MockReplayStrictError`, `MockReplayAssertionError`                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `mock-replay-harness/vite`       | Node.js (Vite dev server)                              | `mockReplay`, `mockReplayVitePlugin`, `mockReplayHarness`, `FixtureStore`, `resolveFixtureFilePath`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `mock-replay-harness/server`     | Node.js / Next.js SSR / CI                             | `installServerHarness`, `installNodeHttpHarness`, `parseNodeHttpArgs`, `replayRealtimeInNode`, `createNodeFetchEventSourceClass`, `createNodeReplayWebSocketClass`, `ServerHarnessController`                                                                                                                                                                                                                                                                                                                                                                                                       |
| `mock-replay-harness/devtools`   | Node.js (Standalone DevTools Studio)                   | `startDevToolsStudio`, `renderDevToolsStudioHtml`, `renderDevToolsStudioCss`, `renderDevToolsStudioScript`, `createDevToolsController`, `compareJsonValues`, `compareRequests`, `compareResponses`, `LiveOverrideStore`, `ActivityMonitor`, `DEVTOOLS_CHANNEL`, `DEVTOOLS_PROTOCOL_VERSION`, `DEVTOOLS_ACTIONS`                                                                                                                                                                                                                                                                                     |
| `mock-replay-harness/core`       | Core engine & utilities                                | `MockReplayEngine`, `ChaosEngine`, `SeededRandom`, `NETWORK_PROFILES`, `LiveOverrideStore`, `ActivityMonitor`, `compareResponses`, `createDevToolsController`, `FixtureStore`, `createRequestMatcher`, `createProtocolRegistry`, `RealtimeScheduler`, `RealtimeSessionManager`, `createSSEParser`, `formatSSEEvent`, `createSanitizer`, `createLogger`, `createSeedFixture`, `generateFixturesFromOpenApi`, `normalizeConfig`, `normalizeStrictConfig`, `normalizeDevToolsConfig`, `resolveMode`, strict helpers, `isFixtureEntry`, `isFixtureFileSchema`, `isRealtimeSessionRecord`, error classes |

### Harness Controller Methods (`installHarness` / `installServerHarness`)

| Category                | Methods                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lifecycle & Mode        | `uninstall()`, `getMode()`, `setMode(mode)`, `getStats()`, `resetStats()`, `reloadFixtures()` (server)                                                                                                                                                                                                                                                      |
| Fixtures                | `getFixtures(opts)`, `getFixtureSequence(sig, opts)` (browser), `hasFixture(req, opts)`, `exportFixtures()`, `loadFixtures(fixtures)` (browser), `clearFixtures()` (browser)                                                                                                                                                                                |
| Sessions & Scenarios    | `createSession(id, opts)`, `getSession(id)`, `getActiveSession()`, `getActiveSessionId()`, `setActiveSession(id)`, `listSessions()` (browser), `resetSession(id)`, `resetSequence(sig, id)`, `resetAllSessions()` (browser), `deleteSession(id)` (browser), `getSessionHistory(id)`, `getScenario()`, `setScenario(name)`, `listScenarios()`                |
| Protocols & Diagnostics | `registerProtocol(matcher)`, `listProtocols()`, `detectProtocol(req)`, `explainMiss(req, opts)`                                                                                                                                                                                                                                                             |
| Real-Time (WS & SSE)    | `loadRealtimeSessions(sessions)`, `getRealtimeSessions(opts)`, `clearRealtimeSessions()`, `getActiveConnections()`, `stopAllRealtime()`, `resetRealtime()`, `setReplaySpeed(speed)`, `getRealtimeStats()`                                                                                                                                                   |
| Strict Mode             | `isStrictMode()`, `getStrictViolations()`, `clearStrictViolations()`, `getUnusedFixtures(opts)`, `assertStrict(opts)`                                                                                                                                                                                                                                       |
| Chaos & DevTools        | `enableChaos()`, `disableChaos()`, `isChaosEnabled()`, `setNetworkProfile(profile)`, `getNetworkProfile()`, `addChaosScenario(input)`, `removeChaosScenario(idOrName)`, `listChaosScenarios()`, `activateChaosScenario(idOrName)`, `deactivateChaosScenario(idOrName)`, `setChaosSeed(seed)`, `resetChaos()`, `getChaosStats()`, `devtoolsBridge` (browser) |

### CLI Commands (`npx mock-replay-harness <command>`)

| Command                             | Description                                                                                                                                  |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `init [options]`                    | Interactive setup (`--mode`, `--fixtures-dir`, `--dir`, `--yes`, `--force`)                                                                  |
| `inspect [file]`                    | List recorded HTTP fixtures and real-time sessions                                                                                           |
| `stats [file]`                      | Display breakdown by protocol, HTTP method, status code, scenarios, and real-time events                                                     |
| `validate [file]`                   | Validate fixture file JSON structure, entries, and real-time sessions                                                                        |
| `clear [file]`                      | Clear all HTTP fixtures and real-time sessions from a fixture file                                                                           |
| `seed <METHOD> <URL> [options]`     | Seed a sanitized fixture (`--file`, `--body`, `--req-body`, `--status`, `--scenario`, `--append`)                                            |
| `import-openapi <spec> [options]`   | Generate seeded fixtures from OpenAPI 3.x / Swagger 2.0 JSON (`--file`, `--scenario`, `--no-errors`)                                         |
| `studio [options]`                  | Launch standalone authenticated DevTools Studio server (`--file`, `--fixtures-dir`, `--port`, `--host`, `--mode`, `--token`, `--allow-save`) |
| `--version` / `-v`, `--help` / `-h` | Display package version or CLI usage                                                                                                         |

---

## Configuration Options

All options are validated eagerly via `normalizeConfig()` and throw `MockReplayConfigError` on invalid values.

### Core & Plugin Options

| Option                | Type                                                          | Default                                                                           | Description                                                                   |
| --------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `mode`                | `"auto" \| "record" \| "replay" \| "passthrough" \| "strict"` | `"auto"` (`mockReplay`), `"replay"` (`MockReplayEngine` / `installServerHarness`) | Operating mode                                                                |
| `fixturesDir`         | `string`                                                      | `undefined`                                                                       | Directory for persisting and loading fixture files (sorted deterministically) |
| `fixtureFile`         | `string`                                                      | `"fixtures/mock-replay-session.json"`                                             | Explicit single fixture file path                                             |
| `include` / `exclude` | `(string \| RegExp)[]`                                        | `undefined`                                                                       | URL allowlist / denylist patterns                                             |
| `replayDelayMs`       | `number`                                                      | `0`                                                                               | Optional artificial delay (ms) for HTTP replays                               |
| `silent`              | `boolean`                                                     | `false`                                                                           | Suppress terminal banner and event logs                                       |
| `endpoint` (Vite)     | `string`                                                      | `"/__mock_replay"`                                                                | Internal Vite middleware base route                                           |
| `autoInstall` (Vite)  | `boolean`                                                     | `true`                                                                            | Automatically inject browser harness script tag into `index.html`             |

### Subsystem Options

| Section        | Key Options & Defaults                                                                                                                                                                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `protocols`    | `rest: true`, `jsonRpc: { enabled: true, ignoreId: true, syncResponseId: true, resolveBatchFromIndividual: true }`, `graphql: { enabled: true, matchQuery: "anonymous-only", ignoreFormatting: true, resolveBatchFromIndividual: true }`, `custom: []`                                                                          |
| `realtime`     | `enabled: true`, `timing: "realtime"`, `speed: 1`, `maxDelayMs: null`, `websocket: { enabled: true, recordBinary: true, syncOutgoing: false, excludeProtocols: ["vite-hmr"] }`, `sse: { enabled: true, recordReconnects: true }`                                                                                                |
| `matching`     | `exact: false`, `ignoreQueryParams: ["_t", "timestamp"]`, `ignoreBodyFields: ["timestamp", "_t"]`, `ignoreHeaders: []`, `matchHeaders: []`, `ignorePaths: []`, `ignoreUuids: false`, `ignoreTimestamps: false`, `ignoreNonces: false`, `normalizeTrailingSlash: false`, `ignorePatterns: []`, `rules: []`, `customMatchers: []` |
| `sequencing`   | `enabled: true`, `onExhausted: "repeat-last"` (`"repeat-last" \| "cycle" \| "error" \| "fallback"`), `fallbackResponse: null`                                                                                                                                                                                                   |
| `stateful`     | `enabled: true`, `isolateSessions: true`, `recordHistory: true`, `defaultSessionId: "default"`, `sessionHeader: null`, `scenario: "default"`, `scenarioHeader: null`                                                                                                                                                            |
| `sanitization` | `enabled: true`, `replacement: "[REDACTED]"`, `fields: []`, `headers: []`, `paths: []`, `patterns: []`, `detectBuiltInPatterns: true`                                                                                                                                                                                           |
| `strict`       | `enabled: false` (`true` when `mode === "strict"`), `failOnMissing: true`, `failOnSequenceExhausted: true`, `failOnRealtimeMiss: true`, `blockPassthrough: false`, `failOnUnusedFixtures: false`, `validateResponses: true`, `throwOnRealtimeMiss: true`, `validateMatch`                                                       |
| `chaos`        | `enabled: false`, `seed: null`, `networkProfile: "online"` (`"online" \| "fast-4g" \| "regular-4g" \| "3g" \| "slow-3g" \| "offline"` or custom `NetworkProfileConfig`), `scenarios: []`, `onChaosEvent`                                                                                                                        |
| `devtools`     | `enabled: false`, `maxActivityEntries: 500`, `allowPersistentSaves: false`, `authToken`                                                                                                                                                                                                                                         |
| `logging`      | `enabled: false` (engine) / `true` (Vite), `level: "info"` (`"silent" \| "error" \| "warn" \| "info" \| "debug"`), `writer`                                                                                                                                                                                                     |

### Environment Variables

| Variable                                             | Purpose                                                                     |
| ---------------------------------------------------- | --------------------------------------------------------------------------- |
| `MOCK_REPLAY_MODE` / `VITE_MOCK_REPLAY_MODE`         | Mode used when `options.mode` is omitted                                    |
| `MOCK_REPLAY_SCENARIO` / `VITE_MOCK_REPLAY_SCENARIO` | Active named scenario                                                       |
| `MOCK_REPLAY_FIXTURES_DIR`                           | Default fixtures directory when `fixturesDir` and `fixtureFile` are omitted |
| `MOCK_REPLAY_SPEED` / `VITE_MOCK_REPLAY_SPEED`       | Real-time playback speed (`instant` or positive number)                     |

---

## Practical Examples

All runnable examples are verified automatically by `tests/examples.test.ts`:

| Example                                                                                     | Description                                                                                     | Run Command                                                 |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| [`examples/chaos-engineering/`](./examples/chaos-engineering/README.md)                     | Deterministic seeded Chaos scenarios, HTTP 503 recovery, malformed payloads & network resets    | `node examples/chaos-engineering/run-example.mjs`           |
| [`examples/devtools-studio/`](./examples/devtools-studio/README.md)                         | Standalone DevTools Studio server, live response overrides, response diffs & activity logs      | `node examples/devtools-studio/run-example.mjs`             |
| [`examples/react-app/`](./examples/react-app/README.md)                                     | Practical React + Vite + Browser app using Chaos Engine, DevTools Studio & Chrome Extension     | See React example README                                    |
| [`examples/vitest-testing/`](./examples/vitest-testing/README.md)                           | Vitest offline unit & integration tests, strict mode, assertions, and Node.js WS/SSE replay     | `node examples/vitest-testing/run-example.mjs`              |
| [`examples/playwright-e2e/`](./examples/playwright-e2e/README.md)                           | Playwright `test.extend()` E2E fixture, parallel isolation, REST/SSE/WS strict replay           | `node examples/playwright-e2e/run-example.mjs`              |
| [`examples/ci-cd/`](./examples/ci-cd/README.md)                                             | Ready-to-use CI/CD templates for GitHub Actions, GitLab CI, CircleCI, and Azure Pipelines       | See CI/CD templates & guide                                 |
| [`examples/multi-protocol-and-realtime/`](./examples/multi-protocol-and-realtime/README.md) | REST, JSON-RPC 2.0, GraphQL, and `RealtimeScheduler` offline replay                             | `node examples/multi-protocol-and-realtime/run-example.mjs` |
| [`examples/custom-matchers/`](./examples/custom-matchers/README.md)                         | Custom matching rules and domain protocol matcher (`action-rpc`)                                | `node examples/custom-matchers/run-example.mjs`             |
| [`examples/nextjs-app-router/`](./examples/nextjs-app-router/README.md)                     | Next.js App Router server-side replay via `instrumentation.js`                                  | See example README                                          |
| [`demo/`](./demo/README.md)                                                                 | Interactive Vite + Node demo covering Fetch, XHR, matching, polling, sessions, and sanitization | `cd demo && npm install && npm run dev:replay`              |

### Fixture File Schema (`schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-21T00:00:00.000Z",
  "fixtures": [
    {
      "signature": "GET::/api/users::null",
      "recordedAt": "2026-12-21T00:00:00.000Z",
      "sequenceIndex": 0,
      "order": 0,
      "request": { "method": "GET", "url": "/api/users", "headers": {}, "body": null },
      "response": { "status": 200, "statusText": "OK", "headers": {}, "body": { "users": [] } }
    }
  ],
  "realtimeSessions": [
    {
      "id": "ws-1",
      "kind": "websocket",
      "signature": "WS::ws://localhost:8080/chat",
      "url": "ws://localhost:8080/chat",
      "events": [
        { "seq": 0, "type": "open", "offsetMs": 0 },
        {
          "seq": 1,
          "type": "message",
          "direction": "incoming",
          "offsetMs": 25,
          "dataType": "text",
          "data": "{\"msg\":\"welcome\"}"
        }
      ]
    }
  ]
}
```

---

## Error Handling

All custom error classes preserve `instanceof` checks across ESM and CommonJS boundaries and expose stable `code` and diagnostic fields:

| Error Class                        | Code                             | When Thrown                                                                                                                                 | Key Properties                                                                                                               |
| ---------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `MockReplayConfigError`            | `MOCK_REPLAY_CONFIG_ERROR`       | Invalid option passed to `normalizeConfig`, `MockReplayEngine`, `mockReplay`, or `installHarness`                                           | `field`                                                                                                                      |
| `MockReplayMissError`              | `MOCK_REPLAY_MISS`               | Unmatched HTTP request in `"replay"` or `"strict"` mode                                                                                     | `signature`, `method`, `url`, `protocol`, `sessionId`, `occurrence`, `diagnostics`                                           |
| `MockReplaySequenceExhaustedError` | `MOCK_REPLAY_SEQUENCE_EXHAUSTED` | Sequenced endpoint exhausted with `sequencing.onExhausted: "error"`                                                                         | `signature`, `method`, `url`, `protocol`, `sessionId`, `occurrence`, `total`, `diagnostics`                                  |
| `MockReplayFixtureError`           | `MOCK_REPLAY_FIXTURE_ERROR`      | Corrupted JSON, invalid fixture schema, or invalid path in `FixtureStore`                                                                   | `filePath`, `cause`                                                                                                          |
| `MockReplayStrictError`            | `MOCK_REPLAY_STRICT_ERROR`       | Strict mode violation (missing fixture, request/response mismatch, exhausted sequence, blocked passthrough, real-time miss, unused fixture) | `kind`, `violations`, `signature`, `method`, `url`, `protocol`, `sessionId`, `scenario`, `diagnostics`, `expected`, `actual` |
| `MockReplayAssertionError`         | `MOCK_REPLAY_ASSERTION_ERROR`    | Testing assertion failure (`assertRequested`, `assertNoMisses`, `assertAllFixturesUsed`, etc.)                                              | `expected`, `actual`                                                                                                         |
| `MockReplayChaosError`             | `MOCK_REPLAY_CHAOS_ERROR`        | Injected network failure, offline profile, or simulated response timeout when Chaos Engine is enabled                                       | `faultType`, `failureCode`, `scenarioName`, `url`, `method`, `protocol`, `status`                                            |

```ts
import { MockReplayConfigError, MockReplayMissError } from "mock-replay-harness";

try {
  await fetch("/api/orders");
} catch (error) {
  if (error instanceof MockReplayMissError) {
    console.error("Missed signature:", error.signature);
    console.error("Closest fixtures:", error.diagnostics?.closestMatches);
  } else if (error instanceof MockReplayConfigError) {
    console.error("Invalid config option:", error.field);
  }
}
```

### Troubleshooting Tips

- **Unexpected replay miss**: Inspect `error.diagnostics` or call `harness.explainMiss(req)` to see closest recorded fixtures and exact diff reasons (query params, variables, headers, or active scenario).
- **Corrupted fixture file**: Run `npx mock-replay-harness validate <file>` to pinpoint invalid JSON or `npx mock-replay-harness clear <file>` to reset.
- **Vite HMR interrupted**: Keep `"vite-hmr"` in `realtime.websocket.excludeProtocols` (added automatically by `mockReplay()`).
- **Hanging tests with real-time streams**: Always call `harness.uninstall()` or `harness.stopAllRealtime()` in `afterEach()` so scheduled timers are cancelled immediately.

---

## Testing

### Testing Applications With Mock & Replay Harness

```ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installHarness, type BrowserHarnessController } from "mock-replay-harness/browser";
import fixtures from "./fixtures/mock-replay-session.json";

describe("Users screen", () => {
  let harness: BrowserHarnessController;

  beforeEach(() => {
    harness = installHarness({
      mode: "replay",
      fixtures,
      realtime: { timing: "instant" }
    });
  });

  afterEach(() => {
    harness.resetSession();
    harness.resetRealtime();
    harness.uninstall();
  });

  it("renders recorded users completely offline", async () => {
    const res = await fetch("/api/users");
    expect(res.status).toBe(200);
  });
});
```

### Running the Library Test Suite

This repository enforces **100% Statements, 100% Branches, 100% Functions, and 100% Lines** test coverage across every source file in `src/` with zero coverage-ignore directives:

```bash
npm run test:unit        # Fast unit tests
npm run test:integration # Local HTTP, Vite, WebSocket, and SSE integration tests
npm run test:coverage    # Full test suite with 100% V8 coverage enforcement
npm run test:vite-compat # Standalone Vite compatibility smoke test
```

---

## Development Setup

```bash
git clone https://github.com/M7moudMostafa/mock-replay-harness.git
cd mock-replay-harness
npm ci
npm run build
npm run validate
```

### Automated Quality Tooling

- **Prettier** (`.prettierrc.json`, `.prettierignore`) enforces consistent formatting across TypeScript, JavaScript, JSON, YAML, and Markdown.
- **ESLint v9** (`eslint.config.js`) enforces TypeScript-aware linting, browser-safe module boundaries (`no-restricted-imports` for `node:*`), no coverage-ignore pragmas, and conflict-free Prettier integration.
- **EditorConfig** (`.editorconfig`) standardizes UTF-8, LF line endings, 2-space indentation, and trailing newline behavior across editors.
- **Husky + lint-staged + Commitlint** (`.husky/`, `commitlint.config.js`) automatically run staged lint/format checks on `pre-commit`, validate Conventional Commits on `commit-msg`, and run typecheck, lint, format check, build, and tests on `pre-push`.

---

## Available npm Scripts

| Script                     | Purpose                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `npm run clean`            | Remove `dist/` and `coverage/` build artifacts                                                               |
| `npm run dev`              | Watch-compile TypeScript ESM outputs and declarations (`tsc -p tsconfig.build.json --watch`)                 |
| `npm run build`            | Build dual ESM (`dist/esm`) and CommonJS (`dist/cjs`) outputs with `.d.ts` declarations and source maps      |
| `npm run typecheck`        | Run strict TypeScript type-checking (`tsc --noEmit`)                                                         |
| `npm run lint`             | Run ESLint across source, tests, scripts, examples, and demo files                                           |
| `npm run lint:fix`         | Run ESLint with automatic fixes                                                                              |
| `npm run format`           | Format repository files with Prettier                                                                        |
| `npm run format:check`     | Verify Prettier formatting without modifying files                                                           |
| `npm run test`             | Run the full Vitest test suite                                                                               |
| `npm run test:watch`       | Run Vitest in interactive watch mode                                                                         |
| `npm run test:unit`        | Run unit tests only                                                                                          |
| `npm run test:integration` | Run Vite, real-time WS/SSE, and multi-protocol E2E integration tests                                         |
| `npm run test:coverage`    | Run full test suite and enforce 100% coverage thresholds                                                     |
| `npm run test:vite-compat` | Run standalone Vite 4/5/6 compatibility smoke test                                                           |
| `npm run build:check`      | Verify zero runtime deps, dual ESM/CJS exports, browser bundle, CLI binary, and tarball contents             |
| `npm run pack:check`       | Preview `npm pack --dry-run` published file list                                                             |
| `npm run validate`         | Run complete local validation (`format:check`, `lint`, `typecheck`, `build`, `build:check`, `test:coverage`) |
| `npm run verify`           | Alias for `npm run validate`                                                                                 |

---

## Browser and Runtime Compatibility

| Environment                | Supported Versions                                              | Notes                                                                                               |
| -------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Node.js                    | `>= 18.0.0` (CI-verified: 18, 20, 22, 24)                       | Full ESM, CommonJS, `fetch`, `node:http`/`node:https`, and pure-Node WS/SSE replay                  |
| Vite (optional peer)       | `>= 4.0.0` (CI-verified: 4, 5, 6)                               | `mockReplay()` plugin with automatic `vite-hmr` exclusion                                           |
| Vitest (optional peer)     | `>= 1.0.0` (CI-verified: Vitest 3)                              | `mock-replay-harness/vitest` (`setupMockReplay`, `createVitestFixture`, `withMockReplay`, matchers) |
| Playwright (optional peer) | `@playwright/test >= 1.40.0`                                    | `mock-replay-harness/playwright` (`attachPlaywrightHarness`, `createPlaywrightFixture`)             |
| Modern Browsers            | ES2022+ (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`) | `mock-replay-harness/browser` bundles cleanly with zero Node.js built-ins                           |
| TypeScript                 | `>= 5.0` (optional for consumers)                               | Bundled `.d.ts` + `.d.ts.map`; supports `NodeNext`, `Node16`, and `Bundler` resolution              |

---

## Project Architecture

```text
src/
├── index.ts                 # Full public API barrel
├── cli.ts                   # Node.js CLI entry point
├── core/
│   ├── config.ts            # Option normalization & eager validation
│   ├── engine.ts            # MockReplayEngine orchestration
│   ├── matcher.ts           # Request matching & miss diagnostics
│   ├── normalize.ts         # Deterministic URL/header/JSON normalization
│   ├── sanitizer.ts         # Secret & token redaction
│   ├── scrubber.ts          # Legacy v1 object scrubbing helper
│   ├── seeder.ts            # Contract-first fixture seeding & OpenAPI import
│   ├── session.ts           # Isolated stateful sessions & sequencing cursors
│   ├── shared.ts            # Shared deep clone, JSON-path, regex & body helpers
│   ├── store.ts             # Atomic Node.js JSON fixture persistence
│   ├── strict.ts            # Strict mode violation classification & response validation
│   ├── logger.ts            # Structured developer logs & startup banner
│   ├── types.ts             # TypeScript interfaces, type guards & error classes
│   ├── chaos/               # Seeded PRNG, network profiles, malformed mutations & ChaosEngine
│   ├── devtools/            # Diff comparator, LiveOverrideStore, ActivityMonitor & v1 protocol
│   ├── protocols/           # REST, JSON-RPC 2.0, GraphQL & ProtocolRegistry
│   └── realtime/            # RealtimeScheduler, RealtimeSessionManager, SSE parser, binary codec
├── browser/                 # Browser-safe Fetch, XHR, WebSocket, SSE interceptors, events & DevTools bridge
├── devtools/                # Standalone DevTools Studio HTTP+SSE server & strict-CSP Studio UI
├── server/                  # Node.js / Next.js SSR harness, node:http/https & pure-Node real-time
├── testing/                 # Reusable assertions, Vitest matchers, CI detection & parallel isolation
├── vitest/                  # Vitest integration (`mock-replay-harness/vitest`)
├── playwright/              # Playwright E2E integration (`mock-replay-harness/playwright`)
└── vite/                    # Vite dev-server plugin & embedded DevTools middleware
extensions/
└── chrome/                  # Manifest V3 Chrome Extension (mirrored to dist/chrome-extension/)
docs/
├── CHAOS_ENGINE.md          # Chaos Engineering & Network Simulation guide
├── DEVTOOLS_STUDIO.md       # Standalone & Vite DevTools Studio guide
├── CHROME_EXTENSION.md      # Manifest V3 Chrome Extension installation & usage guide
└── SECURITY.md              # Least-privilege permissions, CSP, redaction & boundary security
```

---

## Contributing

Contributions are welcome. Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md) for the full workflow, branch naming, Conventional Commits specification, and 100% coverage testing requirements.

- For AI coding agents working in this repository, follow [`AGENTS.md`](./AGENTS.md).
- For usage questions or ideas, use [GitHub Discussions](https://github.com/M7moudMostafa/mock-replay-harness/discussions).
- For reproducible bugs or scoped feature requests, open a [GitHub Issue](https://github.com/M7moudMostafa/mock-replay-harness/issues).

---

## Code of Conduct

This project adheres to the Contributor Covenant Code of Conduct. By participating, you agree to uphold the standards described in [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).

---

## License

MIT © [Mock & Replay Harness Contributors](./LICENSE)

---

## Changelog and Release Notes

- Full version history: [`CHANGELOG.md`](./CHANGELOG.md)
- Latest release summary: [`RELEASE_NOTES.md`](./RELEASE_NOTES.md)
- Upgrade and backward compatibility guides (v1.x through v4.2.0): [`MIGRATION.md`](./MIGRATION.md)
