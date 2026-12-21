# Next.js App Router (Server-Side Replay Example)

In **Next.js App Router**, Server Components, Server Actions, and Route Handlers execute `fetch()` on the **Node.js server** rather than in the browser.

This example shows how to use `installServerHarness` from `mock-replay-harness/server` inside Next.js `instrumentation.js` to record and replay server-side `fetch()` calls offline — including switching between named scenarios (`default`/`success`, `empty`, `error`).

## 1. Enable Instrumentation (`next.config.mjs`)

For Next.js 14, enable `experimental.instrumentationHook: true` (in Next.js 15+, `instrumentation.js` is enabled by default):

```js
/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    instrumentationHook: true
  }
};

export default nextConfig;
```

## 2. Register the Server Harness (`src/instrumentation.js`)

See [`src/instrumentation.js`](./src/instrumentation.js):

- Checks `process.env.NEXT_RUNTIME === "nodejs"` so it only runs in the Node.js server runtime.
- Reads `MOCK_REPLAY_MODE` and `MOCK_REPLAY_SCENARIO`.
- Loads and persists fixtures from `./fixtures/session.json` using `FixtureStore`.

## 3. Seed Scenarios Before the Backend Exists

```bash
# Default / success scenario
npx mock-replay-harness seed GET https://api.example.com/users \
  --file fixtures/session.json \
  --body '{"users":[{"id":1,"name":"Ada Lovelace","role":"Architect"}]}'

# Empty state scenario
npx mock-replay-harness seed GET https://api.example.com/users \
  --file fixtures/session.json \
  --scenario empty \
  --body '{"users":[]}'

# Error scenario
npx mock-replay-harness seed GET https://api.example.com/users \
  --file fixtures/session.json \
  --scenario error \
  --status 503 \
  --body '{"error":"Service temporarily unavailable"}'
```

## 4. Run Next.js Offline in Any Scenario

```bash
# Replay default/success
MOCK_REPLAY_MODE=replay npm run dev

# Test empty UI state
MOCK_REPLAY_MODE=replay MOCK_REPLAY_SCENARIO=empty npm run dev

# Test error UI state
MOCK_REPLAY_MODE=replay MOCK_REPLAY_SCENARIO=error npm run dev
```

When your real backend is ready, run `MOCK_REPLAY_MODE=record npm run dev` — real responses automatically replace seeded default fixtures in `fixtures/session.json`.

> **Tip:** If your Next.js app _also_ makes client-side `fetch`/`XHR` calls in `"use client"` components, call `installHarness()` from `mock-replay-harness/browser` inside a client provider component alongside `instrumentation.js`.
