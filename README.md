# Mock & Replay Harness

[![CI](https://github.com/M7moudMostafa/mock-replay-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/M7moudMostafa/mock-replay-harness/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/mock-replay-harness.svg)](https://www.npmjs.com/package/mock-replay-harness)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)](https://nodejs.org/)
[![Dependencies: Zero](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](./package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)

**Mock & Replay Harness** is a deterministic, strict TypeScript, zero-runtime-dependency recording and replay engine for **REST (`fetch` & `XMLHttpRequest`)**, **JSON-RPC 2.0**, **GraphQL**, **WebSockets**, and **Server-Sent Events (SSE)**. Record real backend traffic once, persist automatically sanitized fixtures, and develop or test completely offline.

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
- **First-Class Integrations**: Vite dev-server plugin (`mockReplay()`), browser harness (`mock-replay-harness/browser`), Node.js / Next.js App Router server harness (`mock-replay-harness/server`), and the `mock-replay-harness` CLI.

---

## Installation

```bash
npm install -D mock-replay-harness
```

- Requires **Node.js `>= 18.0.0`**.
- **Vite (`>= 4.0.0`)** is an optional peer dependency required only when using the Vite plugin.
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

| Mode            | Behavior                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `"record"`      | Forwards HTTP requests and real-time connections to the live backend and persists sanitized fixtures and sessions.                         |
| `"replay"`      | Serves exclusively from saved fixtures and real-time sessions with zero live network traffic. Throws `MockReplayMissError` on HTTP misses. |
| `"auto"`        | Replays matching fixtures/sessions when present; transparently records missing ones against the live backend.                              |
| `"passthrough"` | Completely bypasses interception and passes native `fetch`, `XMLHttpRequest`, `WebSocket`, and `EventSource` straight through.             |
| `"strict"`      | Alias for `"replay"`.                                                                                                                      |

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
  include: ["https://api.example.com"]
});

// Reload fixtures from disk at any time
harness.reloadFixtures();
```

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

> **TypeScript `tsconfig.json` note**: Use `"moduleResolution": "NodeNext"`, `"Node16"`, or `"Bundler"` to resolve all subpath exports (`mock-replay-harness/browser`, `mock-replay-harness/server`, `mock-replay-harness/vite`, `mock-replay-harness/core`).

---

## API Reference

### Package Entry Points

| Entry Point                   | Target Environment                                     | Primary Exports                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mock-replay-harness`         | Node.js / Full (browser condition maps to `./browser`) | `mockReplay`, `MockReplayEngine`, `FixtureStore`, `installHarness`, `installServerHarness`, type guards, error classes, all types                                                                                                                                                                                                                                                    |
| `mock-replay-harness/browser` | Browser-safe (0 Node built-ins)                        | `installHarness`, `installFetchHarness`, `installXHRHarness`, `installWebSocketHarness`, `installSSEHarness`, `MockReplayEngine`, `RealtimeScheduler`, protocol matchers, sanitizer, error classes                                                                                                                                                                                   |
| `mock-replay-harness/vite`    | Node.js (Vite dev server)                              | `mockReplay`, `mockReplayVitePlugin`, `mockReplayHarness`, `FixtureStore`, `resolveFixtureFilePath`                                                                                                                                                                                                                                                                                  |
| `mock-replay-harness/server`  | Node.js / Next.js SSR                                  | `installServerHarness`, `ServerHarnessController`                                                                                                                                                                                                                                                                                                                                    |
| `mock-replay-harness/core`    | Core engine & utilities                                | `MockReplayEngine`, `FixtureStore`, `createRequestMatcher`, `createProtocolRegistry`, `RealtimeScheduler`, `RealtimeSessionManager`, `createSSEParser`, `formatSSEEvent`, `createSanitizer`, `createLogger`, `createSeedFixture`, `generateFixturesFromOpenApi`, `normalizeConfig`, `resolveMode`, `isFixtureEntry`, `isFixtureFileSchema`, `isRealtimeSessionRecord`, error classes |

### Harness Controller Methods (`installHarness` / `installServerHarness`)

| Category                | Methods                                                                                                                                                                                                                                                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lifecycle & Mode        | `uninstall()`, `getMode()`, `setMode(mode)`, `getStats()`, `resetStats()`, `reloadFixtures()` (server)                                                                                                                                                                                                                                       |
| Fixtures                | `getFixtures(opts)`, `getFixtureSequence(sig, opts)` (browser), `hasFixture(req, opts)`, `exportFixtures()`, `loadFixtures(fixtures)` (browser), `clearFixtures()` (browser)                                                                                                                                                                 |
| Sessions & Scenarios    | `createSession(id, opts)`, `getSession(id)`, `getActiveSession()`, `getActiveSessionId()`, `setActiveSession(id)`, `listSessions()` (browser), `resetSession(id)`, `resetSequence(sig, id)`, `resetAllSessions()` (browser), `deleteSession(id)` (browser), `getSessionHistory(id)`, `getScenario()`, `setScenario(name)`, `listScenarios()` |
| Protocols & Diagnostics | `registerProtocol(matcher)`, `listProtocols()`, `detectProtocol(req)`, `explainMiss(req, opts)`                                                                                                                                                                                                                                              |
| Real-Time (WS & SSE)    | `loadRealtimeSessions(sessions)`, `getRealtimeSessions(opts)`, `clearRealtimeSessions()`, `getActiveConnections()`, `stopAllRealtime()`, `resetRealtime()`, `setReplaySpeed(speed)`, `getRealtimeStats()`                                                                                                                                    |

### CLI Commands (`npx mock-replay-harness <command>`)

| Command                             | Description                                                                                          |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `init [options]`                    | Interactive setup (`--mode`, `--fixtures-dir`, `--dir`, `--yes`, `--force`)                          |
| `inspect [file]`                    | List recorded HTTP fixtures and real-time sessions                                                   |
| `stats [file]`                      | Display breakdown by protocol, HTTP method, status code, scenarios, and real-time events             |
| `validate [file]`                   | Validate fixture file JSON structure, entries, and real-time sessions                                |
| `clear [file]`                      | Clear all HTTP fixtures and real-time sessions from a fixture file                                   |
| `seed <METHOD> <URL> [options]`     | Seed a sanitized fixture (`--file`, `--body`, `--req-body`, `--status`, `--scenario`, `--append`)    |
| `import-openapi <spec> [options]`   | Generate seeded fixtures from OpenAPI 3.x / Swagger 2.0 JSON (`--file`, `--scenario`, `--no-errors`) |
| `--version` / `-v`, `--help` / `-h` | Display package version or CLI usage                                                                 |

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

| Error Class                        | Code                             | When Thrown                                                                                       | Key Properties                                                                              |
| ---------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `MockReplayConfigError`            | `MOCK_REPLAY_CONFIG_ERROR`       | Invalid option passed to `normalizeConfig`, `MockReplayEngine`, `mockReplay`, or `installHarness` | `field`                                                                                     |
| `MockReplayMissError`              | `MOCK_REPLAY_MISS`               | Unmatched HTTP request in `"replay"` or `"strict"` mode                                           | `signature`, `method`, `url`, `protocol`, `sessionId`, `occurrence`, `diagnostics`          |
| `MockReplaySequenceExhaustedError` | `MOCK_REPLAY_SEQUENCE_EXHAUSTED` | Sequenced endpoint exhausted with `sequencing.onExhausted: "error"`                               | `signature`, `method`, `url`, `protocol`, `sessionId`, `occurrence`, `total`, `diagnostics` |
| `MockReplayFixtureError`           | `MOCK_REPLAY_FIXTURE_ERROR`      | Corrupted JSON, invalid fixture schema, or invalid path in `FixtureStore`                         | `filePath`, `cause`                                                                         |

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

| Environment          | Supported Versions                                              | Notes                                                                                  |
| -------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Node.js              | `>= 18.0.0` (CI-verified: 18, 20, 22, 24)                       | Full ESM and CommonJS support                                                          |
| Vite (optional peer) | `>= 4.0.0` (CI-verified: 4, 5, 6)                               | `mockReplay()` plugin with automatic `vite-hmr` exclusion                              |
| Modern Browsers      | ES2022+ (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`) | `mock-replay-harness/browser` bundles cleanly with zero Node.js built-ins              |
| TypeScript           | `>= 5.0` (optional for consumers)                               | Bundled `.d.ts` + `.d.ts.map`; supports `NodeNext`, `Node16`, and `Bundler` resolution |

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
│   ├── logger.ts            # Structured developer logs & startup banner
│   ├── types.ts             # TypeScript interfaces, type guards & error classes
│   ├── protocols/           # REST, JSON-RPC 2.0, GraphQL & ProtocolRegistry
│   └── realtime/            # RealtimeScheduler, RealtimeSessionManager, SSE parser, binary codec
├── browser/                 # Browser-safe Fetch, XHR, WebSocket, SSE interceptors & event registry
├── server/                  # Node.js / Next.js SSR harness
└── vite/                    # Vite dev-server plugin & middleware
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
- Upgrade and backward compatibility guides (v1.x through v4.1.1): [`MIGRATION.md`](./MIGRATION.md)
