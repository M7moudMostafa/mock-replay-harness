# Mock & Replay Harness

[![npm version](https://img.shields.io/npm/v/mock-replay-harness.svg)](https://www.npmjs.com/package/mock-replay-harness)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A developer-focused, zero-dependency **Mock & Replay Harness** that records, mocks, and deterministically replays **REST (Fetch & XHR)**, **JSON-RPC 2.0**, **GraphQL**, **WebSockets**, and **Server-Sent Events (SSE)** — so frontend developers can build and test without depending on a live backend.

## Highlights in v4.1.0

- **Complete Strict TypeScript Architecture (v4.1.0)** — 100% of the library migrated to strict TypeScript (`strict: true`, zero `@ts-ignore`, zero runtime dependencies) with bundled `.d.ts` declaration files, declaration maps, source maps, generics (`findMatch<TResBody>()`, `FixtureEntry<TReq, TRes>`), and runtime type guards (`isFixtureEntry`, `isFixtureFileSchema`, `isRealtimeSessionRecord`).
- **Dual ESM & CommonJS Support (v4.1.0)** — Ships compiled ESM (`dist/esm`) and CommonJS (`dist/cjs`) builds with conditional `package.json` `exports` for all 5 subpaths and full IntelliSense/autocomplete — ready to consume with zero TypeScript setup required by end users.
- **Engine, Store & Reliability Improvements (v4.1.0)** — Eliminates duplicate request sanitization on the hot matching path, pre-compiles regex/JSON-path matching rules once per config, adds `hasFixture()`, `exportFixtures()`, scenario filtering across `getFixtures()` / `getFixtureSequence()` / `FixtureStore.remove()`, deterministic sorted `fixturesDir` loading, and **100% test coverage** (Statements, Branches, Functions, Lines) across every source module.
- **Effortless Developer Experience** — Drop `mockReplay({ mode: 'auto', fixturesDir: './fixtures' })` into `vite.config.ts` or run `npx mock-replay-harness init`. All supported protocols initialize automatically with sensible defaults, clear validation errors, and readable terminal logs.
- **JSON-RPC 2.0 Support (v3.0.0)** — Detects single calls, notifications, errors, and batch requests; matches by `method` + normalized `params` on shared endpoints; ignores dynamic request `id`s during matching and automatically synchronizes response `id`s on replay.
- **GraphQL Support (v3.0.0)** — Recognizes queries, mutations, anonymous operations, batches, GET queries, `application/graphql`, and persisted queries (APQ); ignores comments, whitespace, and commas; matches by operation type, operation name, and normalized variables; preserves `data`, `errors`, and `extensions`.
- **Modular Smart Matching & Miss Diagnostics (v3.0.0)** — Protocol-specific matchers, custom protocol registration (`protocols.custom` / `registerProtocol()`), custom matching rules (`matching.rules`), and actionable closest-fixture diffs whenever a replay miss occurs.
- **WebSocket Recording & Replay (v4.0.0)** — Intercepts `WebSocket` connections, captures full lifecycles (`open`, outgoing `send`, incoming `message`, `error`, `close`) with text and binary (`ArrayBuffer` / `Blob`) payloads, preserves message order, and replays completely offline.
- **Server-Sent Events (SSE) Recording & Replay (v4.0.0)** — Intercepts `EventSource`, records unnamed and custom named events (`addEventListener`), preserves `lastEventId`, data, ordering, errors, and reconnection sequences, and supports long-running streams with leak-free cancellation.
- **Time-Aware Replay Engine (v4.0.0)** — Replays recorded real-time events in `realtime` (1×), `accelerated` (`speed: 5`), or `instant` (0ms deterministic) mode, with `pause()`, `resume()`, `step()`, `advanceBy(ms)`, `maxDelayMs`, and `syncOutgoing` support.
- **Cross-Version Stability & Backward Compatibility (v1.x–v4.x)** — Verified CI compatibility across Node.js 18/20/22/24 and Vite 4/5/6, full backward compatibility with existing REST/Fetch/XHR fixtures and configs, stateful isolated sessions, request sequencing & polling, named scenarios, contract-first seeding / OpenAPI import, Next.js App Router SSR harness, automatic secret sanitization, atomic fixture persistence, and **zero runtime dependencies**.

---

## Table of Contents

1. [Installation](#installation)
2. [Quick Start](#quick-start)
3. [TypeScript Usage & Module Formats](#typescript-usage--module-formats)
4. [Configuration](#configuration)
5. [Record and Replay Modes](#record-and-replay-modes)
6. [REST Support](#rest-support)
7. [JSON-RPC 2.0 Support](#json-rpc-20-support)
8. [GraphQL Support](#graphql-support)
9. [WebSocket Support](#websocket-support)
10. [Server-Sent Events (SSE) Support](#server-sent-events-sse-support)
11. [Time-Aware Replay Engine](#time-aware-replay-engine)
12. [Fixture Structure](#fixture-structure)
13. [Custom Matchers & Rules](#custom-matchers--rules)
14. [CLI Reference](#cli-reference)
15. [Error Handling & Troubleshooting](#error-handling--troubleshooting)
16. [Migration Guides](#migration-guides)
17. [API Reference](#api-reference)
18. [Real-World Examples](#real-world-examples)

---

## Installation

```bash
npm install -D mock-replay-harness
```

- Requires **Node.js >= 18.0.0** (CI-verified on Node.js 18, 20, 22, and 24).
- **Vite (`>= 4.0.0`, CI-verified on Vite 4, 5, and 6)** is an optional peer dependency required only when using the Vite plugin.
- **TypeScript types included** — ships compiled ESM & CommonJS JavaScript plus `.d.ts` declarations and source maps. Consumers do **not** need `typescript` installed.
- **Zero runtime dependencies**.

---

## Quick Start

### Option 1: Interactive Setup CLI

```bash
npx mock-replay-harness init
```

`init` automatically detects your Vite project, creates `./fixtures` with a starter fixture, generates a sample `mock-replay.config.js` (never overwriting existing files without permission), and prints the exact next steps.

### Option 2: Minimal Vite Configuration (`vite.config.ts`)

```ts
import { defineConfig } from "vite";
import { mockReplay } from "mock-replay-harness";

export default defineConfig({
  plugins: [
    mockReplay({
      mode: "auto",
      fixturesDir: "./fixtures",
    }),
  ],
});
```

Start your Vite dev server (`npm run dev`). You will see clear developer feedback in your terminal:

```text
Mock & Replay Harness

Mode: AUTO
Fixtures: ./fixtures
Protocols: REST, JSON-RPC 2.0, GraphQL, WebSocket, SSE

All systems ready.

[REPLAY] GET /api/users
[RECORD] POST /api/users
[REPLAY] JSON-RPC: getDeviceInfo
[REPLAY] GraphQL: GetMovies
```

Switch modes anytime without editing `vite.config.js` (when `mode` is omitted or delegates to `process.env.MOCK_REPLAY_MODE`):

```bash
MOCK_REPLAY_MODE=record npm run dev
MOCK_REPLAY_MODE=replay npm run dev
MOCK_REPLAY_MODE=auto npm run dev
MOCK_REPLAY_MODE=passthrough npm run dev
```

### Option 3: Programmatic Browser / Test Setup

```js
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "replay",
  fixtures: recordedFixtures,
  realtimeSessions: recordedRealtimeSessions,
  realtime: { timing: "instant" },
});

// REST, JSON-RPC, GraphQL, WebSocket, and EventSource now replay offline
const res = await fetch("/api/users");

// Reset state between tests
harness.resetSession();
harness.resetRealtime();

// Stop active timers/connections and restore native browser APIs
harness.uninstall();
```

### Option 4: Node.js / Next.js Server Harness

```ts
import { installServerHarness } from "mock-replay-harness/server";
import type { MockReplayMode } from "mock-replay-harness";

const harness = installServerHarness({
  mode: (process.env.MOCK_REPLAY_MODE as MockReplayMode | undefined) ?? "auto",
  fixturesDir: "./fixtures",
});
```

---

## TypeScript Usage & Module Formats

As of **v4.1.0**, `mock-replay-harness` is written in strict TypeScript (`strict: true`) and distributes **dual ESM + CommonJS** packages with bundled `.d.ts` declarations and `.d.ts.map` / `.js.map` source maps.

### ESM & CommonJS Imports

```ts
// ESM (TypeScript / Node ESM / Vite / Bundlers)
import {
  MockReplayEngine,
  mockReplay,
  isFixtureEntry,
  isFixtureFileSchema,
  isRealtimeSessionRecord,
  type FixtureEntry,
  type MockReplayEngineOptions,
} from "mock-replay-harness";
import { installHarness } from "mock-replay-harness/browser";
import { installServerHarness } from "mock-replay-harness/server";
```

```js
// CommonJS (Node.js require)
const { MockReplayEngine, mockReplay } = require("mock-replay-harness");
const { installServerHarness } = require("mock-replay-harness/server");
```

### Typed Engine, Generics & Runtime Type Guards

```ts
import {
  MockReplayEngine,
  isFixtureFileSchema,
  type MockReplayEngineOptions,
} from "mock-replay-harness";

interface UserListResponse {
  users: Array<{ id: number; name: string }>;
}

const options: MockReplayEngineOptions = {
  mode: "replay",
  matching: { ignoreQueryParams: ["_t"], ignoreUuids: true },
  protocols: { rest: true, jsonRpc: true, graphql: true },
};

const engine = new MockReplayEngine(options);

// Validate untrusted JSON payloads at runtime with exported type guards
const rawJson: unknown = JSON.parse(serializedFixtures);
if (isFixtureFileSchema(rawJson)) {
  engine.loadFixtures(rawJson);
}

// Check existence without advancing sequence cursors
if (engine.hasFixture({ method: "GET", url: "/api/users" })) {
  const match = engine.findMatch<UserListResponse>({ method: "GET", url: "/api/users" });
  console.log(match.entry?.response.body.users);
}

// Export a schemaVersion: 1 snapshot (HTTP fixtures + real-time sessions)
const snapshot = engine.exportFixtures();
```

---

## Configuration

`mockReplay()` works with zero or minimal options and validates all values eagerly (throwing `MockReplayConfigError` on invalid options).

### Minimal Config

```js
mockReplay({
  mode: "auto",
  fixturesDir: "./fixtures",
});
```

### Full Configuration Reference

```js
mockReplay({
  // Mode & storage
  mode: "auto",                         // "auto" | "record" | "replay" | "passthrough" | "strict"
  fixturesDir: "./fixtures",            // Directory for fixture persistence & loading
  fixtureFile: "fixtures/session.json", // Optional explicit single fixture file path
  include: ["/api", "/rpc", "/graphql"],// Optional allowlist (string | RegExp)
  exclude: ["/__internal"],             // Optional denylist (string | RegExp)
  replayDelayMs: 0,                     // Artificial delay for HTTP replays
  silent: false,                        // Disable terminal banner & event logs

  // Protocols (all enabled by default)
  protocols: {
    rest: true,
    jsonRpc: {
      enabled: true,
      ignoreId: true,                   // Ignore dynamic JSON-RPC ids when matching
      syncResponseId: true,             // Sync replayed response id to incoming request id
      resolveBatchFromIndividual: true, // Compose batch reply from single fixtures if no batch fixture exists
    },
    graphql: {
      enabled: true,
      matchQuery: "anonymous-only",     // "anonymous-only" | "always" | "never"
      ignoreFormatting: true,           // Ignore whitespace, comments, and commas
      resolveBatchFromIndividual: true,
    },
    custom: [],                         // Custom protocol matchers
  },

  // Real-time (WebSocket & SSE)
  realtime: {
    enabled: true,
    timing: "realtime",                 // "realtime" | "accelerated" | "instant"
    speed: 1,                           // Playback speed multiplier (e.g. 5 = 5x faster)
    maxDelayMs: null,                   // Optional cap on pauses between recorded events
    websocket: {
      enabled: true,
      recordBinary: true,               // Base64-encode ArrayBuffer / Blob frames
      syncOutgoing: false,              // Wait for client ws.send() before releasing subsequent server frames
      excludeProtocols: ["vite-hmr"],   // Automatically preserves Vite HMR
    },
    sse: {
      enabled: true,
      recordReconnects: true,           // Capture error -> reconnect -> open cycles
    },
  },

  // Smart request matching
  matching: {
    exact: false,
    ignoreQueryParams: ["_t", "timestamp"],
    ignoreBodyFields: ["timestamp", "_t"],
    ignoreHeaders: ["x-request-id"],
    matchHeaders: [],                   // string[] or "all"
    ignorePaths: ["$.metadata.generatedAt"],
    ignoreUuids: false,
    ignoreTimestamps: false,
    ignoreNonces: false,
    normalizeTrailingSlash: false,
    ignorePatterns: [],
    rules: [],                          // Custom matching rules
    customMatchers: [],                 // Custom protocol matchers
  },

  // Sequencing & polling
  sequencing: {
    enabled: true,
    onExhausted: "repeat-last",         // "repeat-last" | "cycle" | "error" | "fallback"
    fallbackResponse: null,
  },

  // Stateful sessions & named scenarios
  stateful: {
    enabled: true,
    isolateSessions: true,
    recordHistory: true,
    defaultSessionId: "default",
    sessionHeader: null,
    scenario: "default",
    scenarioHeader: null,
  },

  // Automatic secret sanitization
  sanitization: {
    enabled: true,
    replacement: "[REDACTED]",
    fields: [],                         // Merged with built-in sensitive fields
    headers: [],                        // Merged with built-in sensitive headers
    paths: [],
    patterns: [],
  },

  // Logging
  logging: {
    enabled: true,
    level: "info",                      // "silent" | "error" | "warn" | "info" | "debug"
  },
});
```

### Supported Environment Variables

| Environment Variable | Purpose |
| --- | --- |
| `MOCK_REPLAY_MODE` / `VITE_MOCK_REPLAY_MODE` | Mode when `options.mode` is omitted (`auto`, `record`, `replay`, `passthrough`, `strict`) |
| `MOCK_REPLAY_SCENARIO` / `VITE_MOCK_REPLAY_SCENARIO` | Active named scenario (`default`, `empty`, `error`, etc.) |
| `MOCK_REPLAY_FIXTURES_DIR` | Default fixtures directory when neither `fixturesDir` nor `fixtureFile` is passed |
| `MOCK_REPLAY_SPEED` / `VITE_MOCK_REPLAY_SPEED` | Real-time playback speed (`instant` or positive number like `5`) |

---

## Record and Replay Modes

| Mode | Behavior |
| --- | --- |
| `"record"` | Forwards requests and real-time connections to the live backend and persists sanitized fixtures and sessions. |
| `"replay"` | Serves everything exclusively from saved fixtures/sessions with **zero** live network traffic. Throws `MockReplayMissError` (with closest-fixture diff hints) for HTTP misses and emits error/close for missing real-time sessions. |
| `"auto"` | Replays existing fixtures/sessions when matched; transparently contacts the live backend and records missing ones. |
| `"passthrough"` | Completely bypasses interception and passes native `fetch`, `XMLHttpRequest`, `WebSocket`, and `EventSource` straight through without interference. |
| `"strict"` | Alias for `"replay"`. |

Modes can also be switched at runtime using `harness.setMode("replay")` or `engine.setMode("record")`.

---

## REST Support

All v1.x and v2.x REST features work identically over both `fetch` and `XMLHttpRequest`:

- **Deterministic Normalization**: Sorts query parameters and JSON keys, strips ignored params/fields/nested JSON paths (`$.items[*].id`, `$..nonce`), and supports opt-in `ignoreUuids`, `ignoreTimestamps`, `ignoreNonces`, `ignorePatterns`, `normalizeTrailingSlash`, and `exact: true`.
- **Sequencing & Polling**: Repeated requests to the same endpoint replay in recording order (`pending` -> `processing` -> `completed`) with configurable exhaustion policies (`repeat-last`, `cycle`, `error`, `fallback`).
- **Stateful Isolated Sessions**: Create independent replay sessions via `createSession("test-a")` or route per-request via `stateful.sessionHeader`.
- **Named Scenarios**: Switch between `"default"`, `"empty"`, `"error"`, or custom scenarios via `setScenario("empty")` or `stateful.scenarioHeader`.
- **Automatic Secret Sanitization**: Redacts Authorization headers, Bearer/Basic tokens, JWTs, API keys, passwords, cookies, and session IDs before persisting without ever mutating live requests or responses.

---

## JSON-RPC 2.0 Support

JSON-RPC 2.0 requests (`{ jsonrpc: "2.0", method, params?, id? }` and batch arrays) are detected automatically on any endpoint (e.g., `/rpc`).

- **Method & Params Matching**: Multiple JSON-RPC methods sharing `POST /rpc` never collide. `params` are normalized using your matching rules (deep key sorting, `ignoreBodyFields`, `ignorePaths`, `ignoreUuids`, etc.).
- **Dynamic Request IDs**: By default (`ignoreId: true`, `syncResponseId: true`), request `id`s are ignored during fixture matching and the replayed response's `id` is dynamically rewritten to match the incoming request's `id` (supporting numbers including `0`, strings, and `null`) without mutating the stored fixture.
- **Notifications**: Requests omitting `id` are distinguished from regular calls and preserve `204 No Content` / empty responses cleanly.
- **Errors**: JSON-RPC error objects (`{ jsonrpc: "2.0", error: { code, message, data }, id }`) are preserved verbatim with synced `id`.
- **Batch Requests**: Supports exact batch recording & replay (including out-of-order server batch replies and mixed notifications) AND automatic batch synthesis from individually recorded method fixtures (`resolveBatchFromIndividual: true`).

```js
// Recorded with id: 1 -> replays cleanly with any dynamic id (e.g. "req-42")
const res = await fetch("/rpc", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    jsonrpc: "2.0",
    method: "getDeviceInfo",
    params: { unit: "tv-1" },
    id: "req-42",
  }),
});
// -> { jsonrpc: "2.0", result: { ... }, id: "req-42" }
```

To disable JSON-RPC detection or require strict ID matching:

```js
mockReplay({
  protocols: {
    jsonRpc: { enabled: true, ignoreId: false },
  },
});
```

---

## GraphQL Support

GraphQL queries, mutations, and batch operations are detected automatically via `POST` JSON (`{ query, operationName?, variables?, extensions? }`), `POST` `Content-Type: application/graphql`, `GET` query parameters (`?query=...&variables=...`), and Apollo Persisted Queries (`extensions.persistedQuery`).

Plain REST search endpoints with `{ query: "books" }` are **not** misclassified as GraphQL because queries are validated with a built-in zero-dependency GraphQL lexer/parser.

- **Operation Matching**: Matches by `operationType` (`query`, `mutation`, `subscription`), `operationName`, and normalized `variables` (`undefined`, `null`, and `{}` are normalized consistently).
- **Formatting Insensitivity**: Whitespace, indentation, newlines, optional commas `,`, and `# comments` are ignored while string literals and block strings `"""..."""` are preserved verbatim.
- **Anonymous Operations**: Anonymous queries such as `{ movies { id title } }` are canonicalized and differentiated cleanly so distinct anonymous operations never collide.
- **Batch Operations**: Supports both direct batch fixtures and fallback composition from individually recorded operations.
- **Response Fidelity**: Preserves `{ data }`, `{ data, errors }`, `{ errors }`, and `extensions` structures.

```js
const res = await fetch("/graphql", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    query: `
      # comments & formatting are ignored
      query GetMovies($genre: String) {
        movies(genre: $genre) { id, title }
      }
    `,
    variables: { genre: "sci-fi" },
  }),
});
```

---

## WebSocket Support

`installHarness()` and `installWebSocketHarness()` intercept `WebSocket` connections automatically.

- **Full Lifecycle Recording**: Captures `open`, outgoing `send`, incoming `message`, `error`, and `close` (including `code`, `reason`, `wasClean`, `initiator`, negotiated subprotocol, and `extensions`) with exact relative timestamps (`offsetMs`) and sequence numbers (`seq`).
- **Text & Binary Frames**: Supports UTF-8 text as well as `ArrayBuffer`, `TypedArray`, and `Blob` frames (stored deterministically as base64 and restored according to `ws.binaryType`).
- **Offline Replay**: Replays recorded connections with zero live WebSocket server required.
- **Interactive Sync (`syncOutgoing: true`)**: Optionally waits for the client to call `ws.send(...)` before releasing subsequent server messages.
- **Multiple Simultaneous Connections & Cleanup**: Each WebSocket instance gets its own isolated scheduler. Calling `ws.close()`, `harness.stopAllRealtime()`, or `harness.uninstall()` cancels every timer immediately with zero leaks.

```js
import { installWebSocketHarness } from "mock-replay-harness/browser";

const uninstall = installWebSocketHarness({
  mode: "replay",
  realtimeSessions: recordedSessions,
  realtime: {
    timing: "accelerated",
    speed: 5,
    websocket: { syncOutgoing: true },
  },
});

const ws = new WebSocket("ws://localhost:8080/chat", ["chat.v1"]);
ws.binaryType = "arraybuffer";
ws.onmessage = (event) => console.log("Received:", event.data);
```

---

## Server-Sent Events (SSE) Support

`installHarness()` and `installSSEHarness()` intercept `EventSource` streams automatically.

- **Named & Unnamed Events**: Captures default `onmessage` events AND custom named SSE events (`event: stock-tick` registered via `addEventListener("stock-tick", ...)`).
- **Metadata Preservation**: Preserves `type`, `lastEventId`, `data`, `origin`, and strict event order.
- **Reconnection Lifecycle**: Captures `error` -> `reconnect` -> `open` transitions and replays `readyState` (`OPEN -> CONNECTING -> OPEN`) deterministically.
- **Long-Running Streams**: Calling `es.close()` or `harness.uninstall()` stops scheduled events immediately with zero hanging timers.

```js
import { installSSEHarness } from "mock-replay-harness/browser";

const uninstall = installSSEHarness({
  mode: "replay",
  realtimeSessions: recordedSessions,
  realtime: { timing: "instant" },
});

const es = new EventSource("/api/events");
es.onmessage = (ev) => console.log("Default:", ev.data, ev.lastEventId);
es.addEventListener("stock-tick", (ev) => console.log("Tick:", ev.data));
```

---

## Time-Aware Replay Engine

Both WebSocket and SSE replay run on `RealtimeScheduler`, guaranteeing strict FIFO recorded order regardless of machine performance.

| Mode | Configuration | Behavior |
| --- | --- | --- |
| Real-time | `{ timing: "realtime", speed: 1 }` | Preserves original recorded intervals between messages. |
| Accelerated / Slowed | `{ timing: "accelerated", speed: 10 }` | Scales intervals by `1 / speed` (`speed: 10` = 10× faster; `speed: 0.5` = 2× slower). |
| Instant | `{ timing: "instant" }` (or `speed: 0` / `Infinity`) | Delivers all events immediately in strict deterministic order for fast tests. |
| Capped Delay | `{ maxDelayMs: 250 }` | Caps long idle gaps between recorded messages without altering order. |

Runtime & test playback controls:

```js
// Change playback speed globally for active and future connections
harness.setReplaySpeed(10); // or harness.setReplaySpeed(Infinity) for instant

// Inspect or control an active connection's scheduler directly
const [conn] = harness.getActiveConnections();
conn.scheduler.pause();
conn.scheduler.step();         // Dispatch exactly one event
conn.scheduler.advanceBy(500); // Advance virtual clock deterministically by 500ms
conn.scheduler.resume();
conn.scheduler.stop();         // Cancel all timers immediately

// Stop or reset all real-time connections
harness.stopAllRealtime();
harness.resetRealtime();
```

---

## Fixture Structure

Fixtures are written atomically to JSON (`schemaVersion: 1`) with full backward compatibility for v1/v2 files. Real-time sessions are stored cleanly under `realtimeSessions` when present.

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-19T07:00:00.000Z",
  "fixtures": [
    {
      "signature": "GET::/api/users::null",
      "recordedAt": "2026-12-19T07:00:00.000Z",
      "durationMs": 14,
      "sequenceIndex": 0,
      "order": 0,
      "request": { "method": "GET", "url": "/api/users", "headers": {}, "body": null },
      "response": { "status": 200, "statusText": "OK", "headers": {}, "body": { "users": [] } }
    },
    {
      "signature": "JSONRPC::POST::/rpc::getDeviceInfo::{\"unit\":\"tv-1\"}",
      "protocol": "json-rpc",
      "protocolMeta": { "protocol": "json-rpc", "isBatch": false, "rpcMethod": "getDeviceInfo", "notification": false },
      "recordedAt": "2026-12-19T07:00:01.000Z",
      "sequenceIndex": 0,
      "request": {
        "method": "POST",
        "url": "/rpc",
        "headers": { "content-type": "application/json" },
        "body": { "jsonrpc": "2.0", "method": "getDeviceInfo", "params": { "unit": "tv-1" }, "id": 1 }
      },
      "response": {
        "status": 200,
        "statusText": "OK",
        "headers": { "content-type": "application/json" },
        "body": { "jsonrpc": "2.0", "result": { "model": "Cinema-4K" }, "id": 1 }
      }
    },
    {
      "signature": "GRAPHQL::POST::/graphql::query::GetMovies::{\"genre\":\"sci-fi\"}",
      "protocol": "graphql",
      "protocolMeta": { "protocol": "graphql", "isBatch": false, "operationType": "query", "operationName": "GetMovies", "anonymous": false },
      "recordedAt": "2026-12-19T07:00:02.000Z",
      "sequenceIndex": 0,
      "request": {
        "method": "POST",
        "url": "/graphql",
        "headers": { "content-type": "application/json" },
        "body": { "query": "query GetMovies($genre: String) { movies(genre: $genre) { id title } }", "variables": { "genre": "sci-fi" } }
      },
      "response": {
        "status": 200,
        "statusText": "OK",
        "headers": { "content-type": "application/json" },
        "body": { "data": { "movies": [{ "id": "1", "title": "Arrival" }] } }
      }
    }
  ],
  "realtimeSessions": [
    {
      "id": "ws-1",
      "kind": "websocket",
      "signature": "WS::ws://localhost:8080/chat",
      "url": "ws://localhost:8080/chat",
      "recordedAt": "2026-12-19T07:00:03.000Z",
      "durationMs": 420,
      "sequenceIndex": 0,
      "metadata": { "protocols": ["chat.v1"], "negotiatedProtocol": "chat.v1", "eventCount": 3 },
      "events": [
        { "seq": 0, "type": "open", "offsetMs": 5, "protocol": "chat.v1" },
        { "seq": 1, "type": "message", "direction": "incoming", "offsetMs": 30, "dataType": "text", "data": "{\"msg\":\"welcome\"}" },
        { "seq": 2, "type": "close", "offsetMs": 420, "code": 1000, "reason": "done", "wasClean": true, "initiator": "client" }
      ]
    }
  ]
}
```

---

## Custom Matchers & Rules

Extend the modular matching engine with custom protocol matchers (`protocols.custom` / `engine.registerProtocol()`) or request normalization rules (`matching.rules`):

```ts
import { MockReplayEngine, type CustomProtocolMatcher } from "mock-replay-harness";

const trpcMatcher: CustomProtocolMatcher = {
  name: "trpc",
  detect: (req) => req.url.includes("/trpc/"),
  buildSignature: (req) =>
    `TRPC::${req.url.split("/trpc/")[1]}::${JSON.stringify(req.body ?? null)}`,
  formatLabel: (req) => `tRPC: ${req.url.split("/trpc/")[1]}`,
  explainDiff: (incoming, candidate) => [
    `diff between ${incoming.url} and ${candidate.request.url}`,
  ],
};

const engine = new MockReplayEngine({
  mode: "replay",
  matching: {
    rules: [
      {
        match: (req) => /\/v\d+\//.test(req.url),
        transform: (req) => ({ ...req, url: req.url.replace(/\/v\d+\//, "/vN/") }),
      },
    ],
  },
  protocols: {
    custom: [trpcMatcher],
  },
});
```

---

## CLI Reference

```bash
# Interactive setup (detects Vite, creates ./fixtures & sample config without overwriting files)
npx mock-replay-harness init
npx mock-replay-harness init --yes --mode auto --fixtures-dir ./fixtures

# Inspect HTTP fixtures (REST/JSON-RPC/GraphQL) & real-time sessions (WS/SSE)
npx mock-replay-harness inspect [fixture-file]

# Summary statistics broken down by protocol, HTTP method, status, and real-time events
npx mock-replay-harness stats [fixture-file]

# Validate fixture JSON structure and real-time sessions
npx mock-replay-harness validate [fixture-file]

# Clear all fixtures and real-time sessions
npx mock-replay-harness clear [fixture-file]

# Seed a contract-first fixture or import an OpenAPI 3.x / Swagger 2.0 spec
npx mock-replay-harness seed GET /api/users --body '{"users":[]}' --scenario empty
npx mock-replay-harness import-openapi ./openapi.json --file fixtures/mock-replay-session.json
```

---

## Error Handling & Troubleshooting

All custom error classes preserve `instanceof` checks across ESM/CommonJS and include structured diagnostic properties:

| Error Class | Code | When Thrown | Key Properties |
| --- | --- | --- | --- |
| `MockReplayConfigError` | `MOCK_REPLAY_CONFIG_ERROR` | Invalid option value passed to `normalizeConfig()`, `MockReplayEngine`, `mockReplay()`, or `installHarness()`. | `field` |
| `MockReplayMissError` | `MOCK_REPLAY_MISS` | Unmatched HTTP request in `"replay"` or `"strict"` mode. | `signature`, `method`, `url`, `protocol`, `sessionId`, `occurrence`, `diagnostics` |
| `MockReplaySequenceExhaustedError` | `MOCK_REPLAY_SEQUENCE_EXHAUSTED` | Sequenced endpoint exhausted when `sequencing.onExhausted === "error"`. | `signature`, `method`, `url`, `protocol`, `sessionId`, `occurrence`, `total`, `diagnostics` |
| `MockReplayFixtureError` | `MOCK_REPLAY_FIXTURE_ERROR` | Corrupted JSON, invalid fixture schema, or invalid store path in `FixtureStore`. | `filePath`, `cause` |

```ts
import { MockReplayMissError, MockReplayConfigError } from "mock-replay-harness";

try {
  await fetch("/api/orders");
} catch (err) {
  if (err instanceof MockReplayMissError) {
    console.error("Missed signature:", err.signature);
    console.error("Closest recorded fixtures:", err.diagnostics?.closestMatches);
  } else if (err instanceof MockReplayConfigError) {
    console.error("Invalid config field:", err.field);
  }
}
```

### Common Issues

- **Replay miss (`MockReplayMissError`)**: Read the error's diagnostic diff lines — they show the closest recorded fixtures and exact reason (different query params, different JSON-RPC method/params, different GraphQL variables, or different active scenario). You can also call `harness.explainMiss(req)` programmatically.
- **Corrupted fixture file (`MockReplayFixtureError`)**: Run `npx mock-replay-harness validate <file>` to pinpoint malformed JSON or `npx mock-replay-harness clear <file>` to reset cleanly.
- **Vite HMR WebSocket interrupted**: The Vite plugin automatically excludes `"vite-hmr"` subprotocols from interception. If you use a custom `include`/`exclude`, keep `realtime.websocket.excludeProtocols: ["vite-hmr"]`.
- **Tests hanging after real-time replay**: Always call `harness.uninstall()` (or `ws.close()` / `es.close()`) in `afterEach()`. `uninstall()` cancels all active timers and restores native browser/Node globals.
- **Named SSE events not captured during recording**: Ensure you attach listeners via `es.addEventListener("custom-event", handler)` on the harnessed `EventSource` instance; the interceptor automatically mirrors custom event types onto the native stream.
- **TypeScript `moduleResolution`**: Use `"moduleResolution": "NodeNext"`, `"Node16"`, or `"Bundler"` in `tsconfig.json` for full subpath export resolution (`mock-replay-harness/browser`, `mock-replay-harness/server`, `mock-replay-harness/vite`, `mock-replay-harness/core`).

---

## Migration Guides

See [`MIGRATION.md`](./MIGRATION.md) for full upgrade instructions covering **v1.x -> v2.0.0**, **v2.x -> v3.0.0**, **v3.0.0 -> v4.0.0**, and **v4.0.x -> v4.1.0**. All existing v1–v4 fixtures and configurations remain backward compatible.

---

## API Reference

### Entry Points (Dual ESM & CommonJS + `.d.ts`)

- `mock-replay-harness` — Full package (Vite plugin `mockReplay`, Core, Browser, Server, types, type guards, error classes).
- `mock-replay-harness/vite` — `mockReplay`, `mockReplayVitePlugin`, `mockReplayHarness`, `FixtureStore`, `resolveFixtureFilePath`.
- `mock-replay-harness/browser` — Browser-safe (zero Node built-ins): `installHarness`, `installFetchHarness`, `installXHRHarness`, `installWebSocketHarness`, `installSSEHarness`, `MockReplayEngine`, `RealtimeScheduler`, protocol matchers, sanitizer, type guards, error classes.
- `mock-replay-harness/server` — `installServerHarness` (Node.js / Next.js SSR).
- `mock-replay-harness/core` — `MockReplayEngine`, `FixtureStore`, `createRequestMatcher`, `createProtocolRegistry`, `RealtimeScheduler`, `RealtimeSessionManager`, `createSSEParser`, `formatSSEEvent`, `createSanitizer`, `createLogger`, `createSeedFixture`, `generateFixturesFromOpenApi`, `normalizeConfig`, `resolveMode`, `isFixtureEntry`, `isFixtureFileSchema`, `isRealtimeSessionRecord`, error classes.

### Controller Methods (`installHarness` / `installServerHarness`)

- Lifecycle: `uninstall()`, `getMode()`, `setMode(mode)`, `getStats()`, `resetStats()`
- Fixtures: `getFixtures(opts)`, `getFixtureSequence(sig, opts)`, `hasFixture(req, opts)`, `exportFixtures()`, `loadFixtures(fixtures)`, `clearFixtures()`
- Sessions & Scenarios: `createSession(id)`, `getSession(id)`, `setActiveSession(id)`, `resetSession(id)`, `resetSequence(sig, id)`, `resetAllSessions()`, `deleteSession(id)`, `getSessionHistory(id)`, `getScenario()`, `setScenario(name)`, `listScenarios()`
- Multi-Protocol: `registerProtocol(matcher)`, `listProtocols()`, `detectProtocol(req)`, `explainMiss(req, opts)`
- Real-Time: `loadRealtimeSessions(sessions)`, `getRealtimeSessions(opts)`, `clearRealtimeSessions()`, `getActiveConnections()`, `stopAllRealtime()`, `resetRealtime()`, `setReplaySpeed(speed)`, `getRealtimeStats()`

---

## Real-World Examples

All examples are automated and verified in the test suite:

- [`examples/multi-protocol-and-realtime/`](./examples/multi-protocol-and-realtime/README.md) — Runnable REST + JSON-RPC 2.0 + GraphQL + Real-Time replay workflow.
- [`examples/custom-matchers/`](./examples/custom-matchers/README.md) — Runnable custom protocol matcher and custom matching rules.
- [`examples/nextjs-app-router/`](./examples/nextjs-app-router/README.md) — Next.js App Router server-side replay with `instrumentation.js`.
- [`demo/`](./demo/README.md) — Interactive Vite + Node demo application.

---

## License

MIT © [Mock & Replay Harness](./LICENSE)
