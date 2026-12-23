# DevTools Studio Guide

**DevTools Studio** (`mock-replay-harness/devtools`) provides a visual, responsive testing and debugging interface backed directly by the live harness engine over a versioned, token-authenticated RPC + Server-Sent Events (SSE) protocol (`v1`).

---

## Launching DevTools Studio

### Option 1: CLI (`npx mock-replay-harness studio`)

```bash
npx mock-replay-harness studio \
  --file fixtures/mock-replay-session.json \
  --port 4310 \
  --mode replay
```

Pass `--allow-save` only when you explicitly want Studio to permit permanent writes back to your fixture file. The CLI prints an authorized localhost URL (`http://127.0.0.1:4310/?token=...`).

### Option 2: Programmatic Server (`startDevToolsStudio`)

```ts
import { MockReplayEngine, FixtureStore } from "mock-replay-harness";
import { startDevToolsStudio } from "mock-replay-harness/devtools";

const store = new FixtureStore("./fixtures/mock-replay-session.json");
const engine = new MockReplayEngine({
  mode: "replay",
  fixtures: store.entries,
  realtimeSessions: store.realtimeSessions
});

const studio = await startDevToolsStudio({
  engine,
  store,
  host: "127.0.0.1",
  port: 4310,
  allowPersistentSaves: false
});

console.log("Open DevTools Studio:", studio.authorizedUrl);
```

### Option 3: Embedded Vite Dev Server Middleware

```ts
import { defineConfig } from "vite";
import { mockReplay } from "mock-replay-harness";

export default defineConfig({
  plugins: [
    mockReplay({
      mode: "auto",
      fixturesDir: "./fixtures",
      devtools: {
        enabled: true,
        allowPersistentSaves: false
      }
    })
  ]
});
```

Visit `http://localhost:5173/__mock_replay/devtools` while Vite is running.

---

## Visual Views (All Live & Functional)

1. **Dashboard**: Live totals for recorded fixtures, replayed hits, misses/faults, active chaos scenarios, operating mode, active network profile, live overrides, and recent activity.
2. **Recordings Explorer**: Search and filter by URL, HTTP method, protocol (`rest`, `jsonrpc`, `graphql`, `custom`), and status code; inspect, edit, export JSON, import JSON, or delete recordings with confirmation; view recorded WebSocket and SSE sessions.
3. **Request / Response Inspector**: Full request/response headers, formatted bodies, protocol metadata (JSON-RPC method, GraphQL operation), scenario, session, duration, and timestamps.
4. **Live Response Editor**: Edit HTTP status codes, status text, headers JSON, and JSON/text bodies with live JSON validation, Preview Diff against original, **Apply Live Override** (non-destructive!), **Restore Original**, and explicitly guarded **Save Permanently**.
5. **Chaos Scenario Manager**: Toggle Chaos Engine, configure deterministic PRNG seed, create/edit/delete/enable/disable scenarios for HTTP errors, network failures, malformed responses, and latency with URL/method/protocol filters, probability, priority, duration, and execution caps.
6. **Network Simulator**: One-click switch between `online`, `fast-4g`, `regular-4g`, `3g`, `slow-3g`, and `offline`, plus custom latency, jitter, timeout, bandwidth, and intermittent connectivity controls.
7. **Request Comparator**: Compare original vs live-overridden responses, custom responses, or original vs actual requests with `+added`, `-removed`, and `~changed` diff highlights.
8. **Activity Monitor**: Live SSE stream of incoming replay, record, miss, passthrough, override, strict-violation, and chaos injection events with kind/chaos/error/text filtering.

---

## Protocol Overview (`v1`)

All communication (Standalone Studio, Vite middleware, Browser bridge, and Chrome Extension) uses the exact same strict allowlisted protocol (`DEVTOOLS_CHANNEL = "mock-replay-harness:devtools"`, `DEVTOOLS_PROTOCOL_VERSION = 1`) via `createDevToolsController(engine, options)`.

See the runnable example in [`examples/devtools-studio/run-example.mjs`](../examples/devtools-studio/run-example.mjs).
