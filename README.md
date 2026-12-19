# Mock & Replay Harness

[![npm version](https://img.shields.io/npm/v/mock-replay-harness.svg)](https://www.npmjs.com/package/mock-replay-harness)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A developer-focused **Mock & Replay Harness** that automatically records and replays real HTTP/REST requests and responses — now evolved in **v2.0.0** into an intelligent, deterministic, stateful, and security-conscious API simulation engine for offline frontend development and testing.

## Highlights in v2.0.0

- **Smart Request Matching** — Configurable request normalization supporting `ignoreQueryParams`, `ignoreHeaders`, `ignoreBodyFields`, nested JSON `ignorePaths` (`$.metadata.generatedAt`, `$.items[*].id`), opt-in `ignoreUuids`, `ignoreTimestamps`, `ignoreNonces`, custom `ignorePatterns`, and strict `exact: true` mode.
- **Stateful Replay Engine** — Session-based replay manager (`createSession`, `resetSession`, `setActiveSession`, `getSessionHistory`) with isolated sessions, per-endpoint sequence tracking, CRUD workflow reproduction, and zero global mutable state.
- **Request Sequencing & Polling Support** — Preserves recording order for repeated requests to the same endpoint (`pending` → `processing` → `completed`), supports configurable exhaustion policies (`"repeat-last"`, `"cycle"`, `"error"`, `"fallback"`), and per-endpoint or full sequence reset.
- **Automatic Secret & Sensitive Data Sanitization** — Security-first redaction of Authorization headers, Bearer/Basic tokens, JWTs, access/refresh tokens, API keys, passwords, cookies, session IDs, sensitive query params, JSON string bodies, and custom fields/paths/patterns — guaranteed never written to fixture files and never mutating live requests or responses.
- **v1.x Foundation Preserved** — Automatic `fetch` and `XMLHttpRequest` interception, local filesystem persistence (`FixtureStore`), zero-config Vite dev plugin, CLI tooling, pure JavaScript (ESM), and zero runtime dependencies.

---

## Table of Contents

1. [Installation](#installation)
2. [Quick Start](#quick-start)
3. [Recording and Replay Modes](#recording-and-replay-modes)
4. [Smart Request Matching](#smart-request-matching)
5. [Stateful Replay](#stateful-replay)
6. [Request Sequencing & Polling](#request-sequencing--polling)
7. [Automatic Secret Sanitization](#automatic-secret-sanitization)
8. [Configuration Reference](#configuration-reference)
9. [API Reference](#api-reference)
10. [CLI](#cli)
11. [Troubleshooting](#troubleshooting)
12. [Migration Guide (v1.x → v2.0.0)](#migration-guide-v1x--v200)

---

## Installation

```bash
npm install -D mock-replay-harness
```

Requires **Node.js >= 18.0.0**. Vite (`>= 4.0.0`) is an optional peer dependency required only if you use `mock-replay-harness/vite`.

---

## Quick Start

### With Vite (`vite.config.js`)

```js
import { defineConfig } from "vite";
import { mockReplayVitePlugin } from "mock-replay-harness/vite";

export default defineConfig({
  plugins: [
    mockReplayVitePlugin({
      mode: process.env.MOCK_REPLAY_MODE || "replay",
      fixtureFile: "fixtures/mock-replay-session.json",
      include: ["/api"],
      matching: {
        ignoreQueryParams: ["timestamp", "nonce", "_t"],
        ignoreBodyFields: ["timestamp", "requestId"],
        ignorePaths: ["$.metadata.generatedAt"]
      },
      sequencing: {
        enabled: true,
        onExhausted: "repeat-last"
      }
    })
  ],
  server: {
    proxy: {
      "/api": "http://localhost:4100"
    }
  }
});
```

#### 1. Record against your live backend

```bash
MOCK_REPLAY_MODE=record npm run dev
```

Interact with your app normally. All matching `fetch` and `XMLHttpRequest` calls are recorded in order and saved to `fixtures/mock-replay-session.json` with sensitive values automatically redacted.

#### 2. Stop your backend and replay offline

```bash
MOCK_REPLAY_MODE=replay npm run dev
```

Your frontend runs completely offline using the recorded fixtures. Every replayed response includes `x-mock-replay-harness: hit`, and **zero** real backend requests are sent.

### Programmatic Browser / Test Setup

```js
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "replay",
  fixtures: recordedFixtures,
  include: ["/api"]
});

// Run your application or test assertions...
const res = await fetch("/api/users");

// Reset session state between tests for deterministic replay
harness.resetSession();

// Restore native window.fetch and window.XMLHttpRequest
harness.uninstall();
```

---

## Recording and Replay Modes

| Mode | Behavior |
| --- | --- |
| `"record"` | Sends real HTTP requests to the backend and persists sanitized responses (preserving sequence order when `sequencing.enabled` is `true`). |
| `"replay"` | Serves responses exclusively from recorded fixtures. Never sends real backend requests; throws `MockReplayMissError` (Fetch) or emits `error` (XHR) on miss. |
| `"strict"` | Alias for `"replay"`. |
| `"auto"` | Replays from fixtures when a match exists; otherwise sends a real request and records the response. |
| `"passthrough"` | Bypasses interception and forwards all requests directly to the network. |

You can switch modes at runtime using `harness.setMode("record")` or `engine.setMode("replay")`.

---

## Smart Request Matching

Configure deterministic request normalization under the `matching` option. Original requests are never mutated, and dynamic values such as UUIDs or arbitrary timestamps are **not** ignored automatically unless explicitly configured — preventing false-positive matches.

```js
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "replay",
  fixtures,
  matching: {
    ignoreQueryParams: ["timestamp", "nonce", "_t"],
    ignoreHeaders: ["x-request-id", "x-trace-id"],
    matchHeaders: ["accept-language", "x-tenant-id"],
    ignoreBodyFields: ["timestamp", "requestId"],
    ignorePaths: [
      "$.metadata.generatedAt",
      "$.items[*].ephemeralId"
    ],
    ignoreUuids: true,
    ignoreTimestamps: true,
    ignoreNonces: true,
    normalizeTrailingSlash: true
  }
});
```

### Nested JSON Paths (`ignorePaths`)

Supported path syntax:
- Dot notation: `"$.metadata.generatedAt"` (or `"metadata.generatedAt"`)
- Array wildcard: `"$.items[*].id"` or `"$.items[].id"`
- Specific array index: `"$.audit[0].traceId"`
- Recursive descent: `"$..correlationId"`
- Bracket-quoted keys: `"$.data['x.y']"`

### Matching Headers with `matchHeaders` and `ignoreHeaders`

- By default (`matchHeaders: []`), volatile browser headers do not affect request matching.
- Set `matchHeaders: ["accept-language", "x-tenant"]` to match only specific headers.
- Set `matchHeaders: "all"` combined with `ignoreHeaders: ["x-request-id"]` to match all headers except ignored ones.

### Exact-Match Mode

Disable all query/body normalization, key sorting, and field stripping with `exact: true`:

```js
const harness = installHarness({
  mode: "replay",
  fixtures,
  matching: {
    exact: true
  }
});
```

---

## Stateful Replay

The stateful replay engine tracks session-scoped state so multi-step workflows (authentication followed by CRUD operations) reproduce deterministically without global mutable state.

### Full Auth + CRUD Workflow Example

```js
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "replay",
  fixtures: recordedCrudFixtures
});

// 1. Login
await fetch("/api/auth/login", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email: "alice@example.com", password: "secret" })
});

// 2. Fetch authenticated user
const me = await (await fetch("/api/users/me")).json();

// 3. Create user
await fetch("/api/users", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Bob" })
});

// 4. Read created user -> { id: 123, name: "Bob" }
const created = await (await fetch("/api/users/123")).json();

// 5. Update user
await fetch("/api/users/123", {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Robert" })
});

// 6. Read updated user -> { id: 123, name: "Robert" }
const updated = await (await fetch("/api/users/123")).json();

// 7. Delete user -> 204
await fetch("/api/users/123", { method: "DELETE" });

// 8. Inspect recorded replay history
console.log(harness.getSessionHistory());

// 9. Reset session for the next deterministic test run
harness.resetSession();
```

### Independent Isolated Sessions

Run multiple concurrent workflows against the same engine without state leakage:

```js
import { MockReplayEngine } from "mock-replay-harness/core";

const engine = new MockReplayEngine({
  mode: "replay",
  fixtures: recordedFixtures
});

const sessionA = engine.createSession("user-a");
const sessionB = engine.createSession("user-b");

// Each session advances its own sequence cursors and history independently
const firstA = sessionA.findMatch({ method: "GET", url: "/api/cart" });
const secondA = sessionA.findMatch({ method: "GET", url: "/api/cart" });

// sessionB still starts from step 0
const firstB = sessionB.findMatch({ method: "GET", url: "/api/cart" });

// Reset only sessionA
sessionA.reset();
```

You can also route HTTP requests to isolated sessions automatically via a request header:

```js
const harness = installHarness({
  mode: "replay",
  fixtures,
  stateful: {
    sessionHeader: "x-replay-session"
  }
});

await fetch("/api/cart", { headers: { "x-replay-session": "test-1" } });
await fetch("/api/cart", { headers: { "x-replay-session": "test-2" } });
```

---

## Request Sequencing & Polling

When an endpoint is called repeatedly during recording (such as background job polling or repeated reads after writes), Mock & Replay Harness preserves every response in order (`sequenceIndex: 0, 1, 2, ...`).

### Polling Example

```js
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "replay",
  fixtures: recordedPollingFixtures,
  sequencing: {
    enabled: true,
    onExhausted: "repeat-last" // "repeat-last" | "cycle" | "error" | "fallback"
  }
});

const poll1 = await (await fetch("/api/jobs/123/status")).json(); // { status: "pending" }
const poll2 = await (await fetch("/api/jobs/123/status")).json(); // { status: "processing" }
const poll3 = await (await fetch("/api/jobs/123/status")).json(); // { status: "completed" }
const poll4 = await (await fetch("/api/jobs/123/status")).json(); // { status: "completed" } (repeat-last)

// Reset sequence counters to replay from "pending" again
harness.resetSequence();
```

### Sequence Exhaustion Strategies (`sequencing.onExhausted`)

| Strategy | Behavior after all recorded responses for a signature are consumed |
| --- | --- |
| `"repeat-last"` *(default)* | Replays the final recorded response indefinitely (ideal for polling terminal states and v1 single-fixture compatibility). |
| `"cycle"` | Loops back to index `0` and replays the sequence cyclically. |
| `"error"` | Fails with `MockReplaySequenceExhaustedError` (a subclass of `MockReplayMissError`). |
| `"fallback"` | Returns `sequencing.fallbackResponse` (static response object or `(request, context) => response` function). |

### Fallback Example

```js
const engine = new MockReplayEngine({
  mode: "replay",
  fixtures,
  sequencing: {
    enabled: true,
    onExhausted: "fallback",
    fallbackResponse: (req, ctx) => ({
      status: 200,
      headers: { "content-type": "application/json" },
      body: { status: "completed", pollCount: ctx.occurrence }
    })
  }
});
```

---

## Automatic Secret Sanitization

Sanitization is **enabled by default** and runs before fixtures are stored in memory, before signatures are computed, and before fixtures are persisted to disk (both in `MockReplayEngine` and as defense-in-depth in the Vite dev middleware). Original application requests and responses are never mutated.

### What Is Sanitized Automatically

- **Headers**: `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, `API-Key`, `X-Auth-Token`, `X-Access-Token`, `X-Refresh-Token`, `X-Session-Id`, `X-Session-Token`, `X-CSRF-Token`, `X-XSRF-Token`.
- **Body & Query Fields** (case-insensitive, nested objects/arrays & JSON strings): `password`, `passwd`, `pwd`, `currentPassword`, `newPassword`, `confirmPassword`, `secret`, `clientSecret`, `privateKey`, `token`, `accessToken`, `access_token`, `refreshToken`, `refresh_token`, `idToken`, `authToken`, `apiKey`, `api_key`, `sessionId`, `session_id`, `sessionToken`, `sid`, `cookie`, `cookies`, `credentials`, and more.
- **Embedded Secret Values**: `Bearer <token>`, `Basic <base64>`, and JWT (`eyJ...`) strings in headers, bodies, and query values.
- **Request Signatures**: Request signatures are computed from sanitized inputs so secrets never leak into fixture `signature` fields on disk.

### Custom Sanitization Rules

```js
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "record",
  sanitization: {
    enabled: true,
    replacement: "[REDACTED]",
    fields: ["ssn", "creditCard", "taxId"],
    headers: ["x-internal-token"],
    paths: ["$.billing.cvv", "$.accounts[*].pin"],
    patterns: [
      { pattern: /sk_live_[A-Za-z0-9]+/g, replacement: "[STRIPE_KEY]" },
      /\b\d{3}-\d{2}-\d{4}\b/
    ]
  }
});
```

### Security Limitations & Considerations

- **Security over secret replay fidelity**: Sensitive values in recorded responses (such as `accessToken` or `Set-Cookie`) are replaced with `"[REDACTED]"` on disk. If your frontend decodes JWT claims locally during offline replay, either handle placeholder tokens in dev/test mode or provide a non-sensitive mock fixture.
- **Custom/domain-specific secret names**: While common credential keys and Bearer/Basic/JWT formats are covered out of the box, proprietary field names (e.g., `customerPin`, `bankRoutingNumber`) or custom token prefixes should be added via `sanitization.fields`, `sanitization.paths`, or `sanitization.patterns`.
- **Binary / opaque payloads**: Sanitization operates on headers, URLs, JSON objects/arrays, JSON strings, and text strings; binary formats (e.g., protobuf, encrypted blobs) are not inspected.
- **URL path secrets**: Sensitive query parameters (`?api_key=...`) are redacted automatically, whereas secrets embedded directly in URL path segments should be redacted via `sanitization.patterns`.

---

## Configuration Reference

All options work consistently across `new MockReplayEngine(options)`, `installHarness(options)`, `installFetchHarness(options)`, `installXHRHarness(options)`, and `mockReplayVitePlugin(options)`. Invalid configuration throws `MockReplayConfigError`.

```js
{
  // Execution mode: "record" | "replay" | "strict" | "auto" | "passthrough"
  mode: "replay",

  // Initial fixtures (Array or { schemaVersion, fixtures })
  fixtures: [],

  // Base URL used to normalize relative vs same-origin URLs
  baseUrl: undefined,

  // URL filters (string substrings/prefixes or RegExp)
  include: ["/api"],
  exclude: ["/__health"],

  // Artificial replay latency in milliseconds
  replayDelayMs: 0,

  // Lifecycle hooks
  onRecord: async (entry) => {},
  onReplay: (entry, meta) => {},
  onMiss: (signature, request, meta) => {},

  // Optional custom signature function (overrides default matcher)
  matchFn: undefined,

  // Smart Request Matching (v2)
  matching: {
    exact: false,
    ignoreQueryParams: ["_t", "timestamp"],
    ignoreBodyFields: ["timestamp", "_t"],
    ignoreHeaders: [],
    matchHeaders: [],           // string[] or "all"
    ignorePaths: [],            // e.g. ["$.metadata.generatedAt"]
    ignoreUuids: false,
    ignoreTimestamps: false,
    ignoreNonces: false,
    normalizeTrailingSlash: false,
    ignorePatterns: []          // RegExp[] or { pattern, placeholder }[]
  },

  // Request Sequencing & Polling (v2)
  sequencing: {
    enabled: true,
    onExhausted: "repeat-last", // "repeat-last" | "cycle" | "error" | "fallback"
    fallbackResponse: null      // Response object or (req, ctx) => Response object
  },

  // Stateful Replay & Sessions (v2)
  stateful: {
    enabled: true,
    isolateSessions: true,
    recordHistory: true,
    defaultSessionId: "default",
    sessionHeader: null,        // Optional request header name for session routing
    scenario: "default",        // Active named scenario ("default", "empty", "error", ...)
    scenarioHeader: null        // Optional request header name for scenario routing
  },

  // Automatic Secret Sanitization (v2)
  sanitization: {
    enabled: true,
    replacement: "[REDACTED]",
    replaceDefaults: false,
    fields: [],                 // Additional sensitive JSON/query field names
    headers: [],                // Additional sensitive header names
    paths: [],                  // Sensitive JSON paths to redact
    patterns: [],               // Custom RegExp or { pattern, replacement } rules
    detectBuiltInPatterns: true,
    sanitizeHeaders: true,
    sanitizeBodies: true,
    sanitizeUrlQueryParams: true,
    sanitizeJsonStrings: true
  }
}
```

### Vite Plugin-Specific Options (`mock-replay-harness/vite`)

In addition to all options above:

| Option | Default | Description |
| --- | --- | --- |
| `fixtureFile` | `"fixtures/mock-replay-session.json"` | Path to local JSON fixture file (relative to Vite root). |
| `endpoint` | `"/__mock_replay"` | Base path for Vite dev server middleware endpoints. |
| `autoInstall` | `true` | Automatically inject browser interceptors into `index.html`. |
| `interceptFetch` | `true` | Intercept `window.fetch`. |
| `interceptXHR` | `true` | Intercept `window.XMLHttpRequest`. |
| `enabled` | `true` | Enable or disable the plugin completely. |

#### Vite Dev Server Endpoints

- `POST /__mock_replay/record` — Sanitize and persist a recorded fixture entry to disk.
- `GET /__mock_replay/fixtures` — Retrieve the current fixture file contents.
- `DELETE /__mock_replay/fixtures` / `POST /__mock_replay/clear` — Clear all recorded fixtures.
- `GET /__mock_replay/status` — Inspect mode, fixture file path, total fixtures, and active v2 capabilities.

---

## API Reference

### Package Exports

| Entry Point | Environment | Key Exports |
| --- | --- | --- |
| `mock-replay-harness` | Node / Browser (conditional) | Full API in Node; browser-safe API in browsers |
| `mock-replay-harness/core` | Node / Universal | `MockReplayEngine`, `FixtureStore`, `createSeedFixture`, `generateFixturesFromOpenApi`, `buildRequestSignature`, `normalizeUrl`, `normalizeRequest`, `createRequestMatcher`, `createSanitizer`, `sanitizeValue`, `scrubObject`, `normalizeHeaders`, `normalizeConfig`, `MockReplayMissError`, `MockReplaySequenceExhaustedError`, `MockReplayConfigError` |
| `mock-replay-harness/browser` | Browser (zero Node imports) | `installHarness`, `installFetchHarness`, `installXHRHarness`, plus all browser-safe core exports |
| `mock-replay-harness/server` | Node.js (Next.js / SSR) | `installServerHarness` (Node `fetch` interception backed by `FixtureStore`) |
| `mock-replay-harness/vite` | Node (Vite) | `mockReplayVitePlugin`, `mockReplayHarness`, `FixtureStore` |

### `MockReplayEngine` & `installHarness` Controller Methods

- `getMode()` / `setMode(mode)` — Get or switch active mode at runtime.
- `findMatch(request, { sessionId }?)` — Match a request in the active or specified session.
- `record(request, response, durationMs?, { sessionId }?)` — Sanitize and record an interaction.
- `loadFixtures(fixtures)` / `getFixtures(options?)` / `getFixtureSequence(signature, options?)` / `clearFixtures()`
- `createSession(sessionId?, options?)` — Create or get an isolated session handle (`findMatch`, `record`, `reset`, `resetSequence`, `getHistory`, `getStats`, `getState`, `setState`, `deleteState`).
- `getSession(sessionId)` / `getActiveSession()` / `getActiveSessionId()` / `setActiveSession(sessionId)` / `listSessions()` / `deleteSession(sessionId)`
- `resetSession(sessionId?)` — Reset cursors, history, state, and stats for a session.
- `resetSequence(signature?, sessionId?)` — Reset sequence cursor for one signature or all signatures in a session.
- `resetAllSessions()` — Reset all sessions.
- `getSessionHistory(sessionId?)` — Inspect ordered replay/record/miss steps.
- `getStats()` / `resetStats()` — Aggregate hit/miss/recorded/passthrough counts.
- `uninstall()` *(on `installHarness` controller)* — Restore native `fetch` and `XMLHttpRequest`.

---

## CLI

Inspect, seed, import OpenAPI specs, validate, or clear local fixture files from the terminal:

```bash
npx mock-replay-harness inspect fixtures/mock-replay-session.json
npx mock-replay-harness stats fixtures/mock-replay-session.json
npx mock-replay-harness validate fixtures/mock-replay-session.json
npx mock-replay-harness clear fixtures/mock-replay-session.json

# Seed fixtures before the backend endpoint exists (Contract-First)
npx mock-replay-harness seed GET /api/users --body ./samples/users.json --status 200
npx mock-replay-harness seed GET /api/users --scenario empty --body '{"users":[]}'
npx mock-replay-harness seed GET /api/users --scenario error --status 500 --body '{"error":"Unavailable"}'

# Import fixtures & named scenarios from an OpenAPI / Swagger JSON spec
npx mock-replay-harness import-openapi ./openapi.json --file fixtures/mock-replay-session.json
```

---

## Contract-First Seeding & Named Scenarios

Start building against an agreed API contract on day one — before the backend endpoint exists — and switch seamlessly to real recordings when ready:

1. **Seed from sample JSON or OpenAPI**: Use `mock-replay-harness seed` or `mock-replay-harness import-openapi` (or `createSeedFixture` / `generateFixturesFromOpenApi` programmatically). Seeded entries are tagged with `seeded: true` and automatically sanitized.
2. **Test multiple named scenarios**: Tag variants with `--scenario empty` or `--scenario error`, then switch at runtime with `harness.setScenario("empty")`, `MOCK_REPLAY_SCENARIO=error`, or the `stateful.scenarioHeader` request header. Untagged (`default`) endpoints continue working across scenarios.
3. **Switch to real recordings**: When the backend is ready, run in `record` mode — real responses automatically replace `seeded: true` placeholders in `FixtureStore`.

---

## Next.js App Router (Server-Side Replay)

In Next.js App Router, Server Components, Server Actions, and Route Handlers call `fetch()` on the **Node.js server** rather than in the browser. Use `installServerHarness` from `mock-replay-harness/server` in `src/instrumentation.js`:

```js
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const mode = process.env.MOCK_REPLAY_MODE;
  if (!mode || mode === "passthrough" || globalThis.__NEXT_MOCK_REPLAY_HARNESS__) return;

  const { installServerHarness } = await import("mock-replay-harness/server");
  globalThis.__NEXT_MOCK_REPLAY_HARNESS__ = installServerHarness({
    mode,
    scenario: process.env.MOCK_REPLAY_SCENARIO || "default",
    fixtureFile: "./fixtures/session.json",
    include: ["https://api.example.com"]
  });
}
```

See the complete walkthrough in [`examples/nextjs-app-router/`](./examples/nextjs-app-router/README.md).

---

## Troubleshooting

- **Replay misses on requests with dynamic fields (UUIDs, timestamps, nonces)**
  Enable explicit rules under `matching`, such as `ignoreQueryParams`, `ignoreBodyFields`, `ignorePaths`, `ignoreUuids: true`, `ignoreTimestamps: true`, or `ignoreNonces: true`. Inspect the `signature` shown in `MockReplayMissError` to see the exact normalized request key.
- **Polling endpoint keeps returning the final response in a second test run**
  Call `harness.resetSession()` or `harness.resetSequence()` in `beforeEach` / `afterEach` to reset replay cursors between tests.
- **Sequence exhausted throws `MockReplaySequenceExhaustedError`**
  This occurs when `sequencing.onExhausted` is set to `"error"` and more requests arrive than were recorded. Record additional occurrences or switch `onExhausted` to `"repeat-last"`, `"cycle"`, or `"fallback"`.
- **Expected a secret token in a replayed response body**
  By default, sensitive fields are redacted to `"[REDACTED]"` before writing to disk. Security takes priority over preserving raw credentials; adjust your test setup to accept redacted tokens or customize `sanitization` rules carefully for non-secret fields.
- **Invalid configuration error at startup**
  v2 validates options eagerly and throws `MockReplayConfigError` with the offending field name. Check option types against the [Configuration Reference](#configuration-reference).

---

## Migration Guide (v1.x → v2.0.0)

v2.0.0 is designed for smooth upgrading — existing v1.x fixture files, `installHarness`, `mockReplayVitePlugin`, `FixtureStore`, and top-level options (`ignoreFields`, `ignoreQueryParams`, `matchHeaders`, `redactKeys`) continue to work.

See the complete step-by-step guide in [`MIGRATION.md`](./MIGRATION.md).

---

## Demo Application

A complete interactive Vite + Node REST demo is included in [`demo/`](./demo/README.md) with pre-recorded, sanitized v2.0.0 fixtures (`demo/fixtures/demo-session.json`) so you can immediately try every capability offline or re-record live:

- **Core Fetch & XHR (v1.x)** — Record and replay `fetch` and `XMLHttpRequest` requests offline.
- **Smart Request Matching** — Sends a new random UUID, nonce, timestamp, `X-Request-Id`, nested `metadata.generatedAt`, and flipped JSON key order on every click while matching deterministically.
- **Request Sequencing & Polling** — Polls `GET /api/jobs/123/status` through `pending` → `processing` → `completed` → `completed` (`repeat-last`), with sequence reset and isolated `session-a` vs `session-b` comparison.
- **Automatic Secret Sanitization** — Sends `Authorization: Bearer`, `X-API-Key`, `password`, and `api_key` query params and compares the response against the `[REDACTED]` fixture persisted on disk.
- **Stateful Auth + CRUD Workflow** — Runs `Login` → `Me` → `Create` → `Read (draft)` → `Update` → `Read (published)` → `Delete (204)` → `Read (404)` with runtime mode/session switching and session history inspection.

```bash
cd demo
npm install
npm run dev:replay
```

Open `http://localhost:5173` to test immediately with zero backend running, or run `npm run backend` alongside `npm run dev:record` to record fresh fixtures.

---

## License

MIT © Mock & Replay Harness Contributors
