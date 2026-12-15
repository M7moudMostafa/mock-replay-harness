# Mock & Replay Harness

[![npm version](https://img.shields.io/npm/v/mock-replay-harness.svg)](https://www.npmjs.com/package/mock-replay-harness)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A developer-focused **Mock & Replay Harness** that automatically records and replays real HTTP/REST requests and responses, allowing frontend developers to work offline without depending on live backend services or unstable staging environments.

## Features

- **Core Recording & Replay Engine** — Coordinate `record`, `replay`, `auto`, and `passthrough` modes with runtime stats and lifecycle hooks.
- **Automatic `fetch` Interception** — Intercepts `string`, `URL`, and `Request` inputs, JSON/text/204 responses, and response headers.
- **Automatic `XMLHttpRequest` Interception** — Full XHR lifecycle emulation (`readyState`, `status`, `responseText`, `response`, `onload`, `onloadend`, `onerror`, headers) for libraries like Axios and legacy XHR clients.
- **Deterministic HTTP Request Matching** — Sorts JSON body keys and query parameters, strips volatile fields (`timestamp`, `_t`), supports optional header matching, and allows custom matchers.
- **Automatic Sensitive Data Redaction** — Recursively redacts secrets (`Authorization`, `Cookie`, `token`, `password`, `apiKey`, etc.) before writing fixtures to disk.
- **Local Filesystem Persistence** — Atomic JSON fixture storage with schema versioning (`FixtureStore`).
- **Zero-Config Vite Plugin** — Auto-installs Fetch & XHR interceptors, persists recordings via Vite dev middleware, and injects fixtures on startup.
- **Strict Offline Replay Guarantee** — In `replay` mode, zero real backend requests are ever sent; unrecorded requests fail fast with `MockReplayMissError`.
- **Pure JavaScript (ESM) & Zero Runtime Dependencies** — Ships clean native ES modules with no build step and no external runtime dependencies.

---

## Installation

```bash
npm install -D mock-replay-harness
```

---

## Quick Start with Vite

### 1. Add the Vite plugin (`vite.config.js`)

```js
import { defineConfig } from "vite";
import { mockReplayVitePlugin } from "mock-replay-harness/vite";

export default defineConfig({
  plugins: [
    mockReplayVitePlugin({
      mode: process.env.MOCK_REPLAY_MODE || "replay",
      fixtureFile: "fixtures/mock-replay-session.json",
      include: ["/api"]
    })
  ],
  server: {
    proxy: {
      "/api": "http://localhost:4100"
    }
  }
});
```

### 2. Record against your live backend

```bash
MOCK_REPLAY_MODE=record npm run dev
```

Use your application normally. All matching `fetch` and `XMLHttpRequest` calls are recorded and saved to `fixtures/mock-replay-session.json` with sensitive fields automatically redacted.

### 3. Stop your backend and replay offline

Stop your backend server, then start Vite in replay mode:

```bash
MOCK_REPLAY_MODE=replay npm run dev
```

Your frontend continues working with the recorded responses. Every replayed response includes the `x-mock-replay-harness: hit` header, and **zero** requests are sent to the backend.

---

## Execution Modes

| Mode | Behavior |
| --- | --- |
| `"record"` | Sends real HTTP requests to the backend and persists every response to fixtures. |
| `"replay"` | Serves responses exclusively from recorded fixtures. Never makes real backend requests; throws `MockReplayMissError` (Fetch) or emits `error` (XHR) on miss. |
| `"strict"` | Alias for `"replay"`. |
| `"auto"` | Replays from fixtures when a match exists; otherwise sends a real request and records the response. |
| `"passthrough"` | Bypasses interception and forwards all requests directly to the network. |

---

## Programmatic Browser API (`mock-replay-harness/browser`)

Use `installHarness` directly in browser apps, Storybook, or test suites:

```js
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "replay",
  fixtures: recordedFixtures,
  include: ["/api"],
  ignoreFields: ["timestamp", "_t"],
  ignoreQueryParams: ["_t"],
  matchHeaders: ["accept-language"],
  replayDelayMs: 0,
  onRecord: async (entry) => {
    console.log("Recorded:", entry.signature);
  },
  onReplay: (entry) => {
    console.log("Replayed:", entry.signature);
  }
});

// Inspect runtime state
console.log(harness.getStats()); // { hits, misses, recorded, passthrough }
harness.setMode("record");

// Restore native window.fetch and window.XMLHttpRequest
harness.uninstall();
```

You can also install interceptors individually using `installFetchHarness(options)` or `installXHRHarness(options)`.

---

## Core API (`mock-replay-harness/core`)

```js
import {
  FixtureStore,
  MockReplayEngine,
  buildRequestSignature,
  normalizeUrl,
  scrubObject
} from "mock-replay-harness/core";

// Deterministic signature generation
const signature = buildRequestSignature(
  {
    method: "POST",
    url: "/api/orders?b=2&a=1&_t=999",
    body: { z: 1, a: 2, timestamp: 1700000000 }
  },
  { ignoreFields: ["timestamp"], ignoreQueryParams: ["_t"] }
);
// => 'POST::/api/orders?a=1&b=2::{"a":2,"z":1}'

// Local filesystem persistence
const store = new FixtureStore("./fixtures/session.json");
store.save(entry);
const found = store.find(signature);
```

---

## Vite Plugin Options (`mock-replay-harness/vite`)

```js
mockReplayVitePlugin({
  mode: "replay",                         // "record" | "replay" | "auto" | "passthrough" | "strict"
  fixtureFile: "fixtures/session.json",   // Local fixture JSON path
  endpoint: "/__mock_replay",             // Vite dev server middleware base route
  include: ["/api"],                      // URL prefixes/substrings to intercept
  exclude: ["/__health"],                 // Additional URL prefixes/substrings to ignore
  ignoreFields: ["timestamp", "_t"],      // JSON body keys ignored during matching
  ignoreQueryParams: ["_t", "timestamp"], // Query params ignored during matching
  matchHeaders: [],                       // Request headers included in signature matching
  redactKeys: ["authorization", "token"], // Keys redacted from recorded fixtures
  replayDelayMs: 0,                       // Artificial latency (ms) on replay
  autoInstall: true,                      // Auto-inject browser interceptors in index.html
  interceptFetch: true,                   // Intercept window.fetch
  interceptXHR: true,                     // Intercept window.XMLHttpRequest
  enabled: true                           // Toggle plugin completely
});
```

### Dev Server Endpoints

When running Vite in development, the plugin exposes:

- `POST /__mock_replay/record` — Persist a recorded fixture entry to disk.
- `GET /__mock_replay/fixtures` — Retrieve the current fixture file contents.
- `DELETE /__mock_replay/fixtures` / `POST /__mock_replay/clear` — Clear all recorded fixtures.
- `GET /__mock_replay/status` — Inspect active mode, fixture file path, and total fixture count.

---

## CLI

Inspect, validate, or clear local fixture files from the terminal:

```bash
npx mock-replay-harness inspect fixtures/mock-replay-session.json
npx mock-replay-harness stats fixtures/mock-replay-session.json
npx mock-replay-harness validate fixtures/mock-replay-session.json
npx mock-replay-harness clear fixtures/mock-replay-session.json
```

---

## Demo Application

A complete Vite + Node REST demo is included in [`demo/`](./demo/README.md) demonstrating recording against a live backend, stopping the backend, and continuing offline in replay mode.

---

## Package Exports

| Entry Point | Environment | Exports |
| --- | --- | --- |
| `mock-replay-harness` | Node / Browser (conditional) | Full API in Node; browser-safe API in browsers |
| `mock-replay-harness/core` | Node / Universal | `MockReplayEngine`, `FixtureStore`, `buildRequestSignature`, `normalizeUrl`, `scrubObject`, `MockReplayMissError` |
| `mock-replay-harness/browser` | Browser (zero Node imports) | `installHarness`, `installFetchHarness`, `installXHRHarness`, `MockReplayEngine`, matcher & scrubber |
| `mock-replay-harness/vite` | Node (Vite) | `mockReplayVitePlugin`, `mockReplayHarness`, `FixtureStore` |

---

## License

MIT © Mock & Replay Harness Contributors
