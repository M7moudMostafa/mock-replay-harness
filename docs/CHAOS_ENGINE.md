# Chaos Engineering Engine Guide

`mock-replay-harness` v4.2.0 ships a deterministic, zero-runtime-dependency **Chaos Engineering Engine** (`ChaosEngine`) integrated across **Fetch**, **XMLHttpRequest**, **WebSocket**, **EventSource (SSE)**, **Node.js `node:http` / `node:https`**, **Vitest**, and **Playwright**.

Chaos is **disabled by default** (`chaos.enabled = false`). When disabled, existing `record`, `replay`, `auto`, `passthrough`, and `strict` behavior is 100% unchanged.

---

## 1. Network Conditions Simulation

### Predefined Network Profiles

| Profile      | Request Latency | Response Latency | Jitter   | Bandwidth     | Offline |
| ------------ | --------------- | ---------------- | -------- | ------------- | ------- |
| `online`     | `0 ms`          | `0 ms`           | `0 ms`   | Unlimited     | No      |
| `fast-4g`    | `30 ms`         | `50 ms`          | `15 ms`  | `500,000 B/s` | No      |
| `regular-4g` | `70 ms`         | `110 ms`         | `30 ms`  | `187,500 B/s` | No      |
| `3g`         | `180 ms`        | `260 ms`         | `70 ms`  | `93,750 B/s`  | No      |
| `slow-3g`    | `400 ms`        | `600 ms`         | `150 ms` | `6,250 B/s`   | No      |
| `offline`    | `0 ms`          | `0 ms`           | `0 ms`   | `0 B/s`       | Yes     |

### Programmatic & Custom Profiles

```ts
import { installHarness } from "mock-replay-harness/browser";

const harness = installHarness({
  mode: "replay",
  fixtures,
  chaos: {
    enabled: true,
    seed: "resilience-suite-1",
    networkProfile: "slow-3g"
  }
});

// Switch dynamically to a custom profile
harness.setNetworkProfile({
  name: "rural-mobile",
  requestLatencyMs: 250,
  responseLatencyMs: 350,
  jitterMs: 80,
  timeoutMs: 3000,
  bandwidthBytesPerSec: 12_500,
  intermittentDropProbability: 0.1
});
```

---

## 2. Network Failure Injection

Supported `networkFailure` types (global or scoped to specific URLs, HTTP methods, and protocols):

- `"disconnect"` (`ERR_INTERNET_DISCONNECTED`)
- `"connection-reset"` (`ECONNRESET`)
- `"abort"` (`ECONNABORTED`)
- `"timeout"` (`ETIMEDOUT`)
- `"intermittent"` (`ERR_INTERMITTENT_CONNECTIVITY`)
- `"dns-failure"` (`ENOTFOUND`)
- `"random-network"` (deterministically selects from the failure pool using the seeded PRNG)

All injected network errors throw typed `MockReplayChaosError` (`code === "MOCK_REPLAY_CHAOS_ERROR"`) in `fetch` / `node:http`, dispatch native `error`/`timeout`/`abort` events in `XMLHttpRequest`, close with code `1006` in `WebSocket`, emit `error` in `EventSource`, and map to authentic Playwright `route.abort(...)` error codes (`connectionreset`, `timedout`, `namenotresolved`, `internetdisconnected`, `aborted`).

---

## 3. HTTP Error Injection

Supports `400`, `401`, `403`, `404`, `408`, `429`, `500`, `502`, `503`, `504`, and any custom `100–599` status code, with custom headers, custom response bodies, `probability`, `consecutiveFailures`, and `recoveryAfter`:

```ts
harness.addChaosScenario({
  name: "payment-503-recovery",
  description: "Fail twice with 503 Service Unavailable, then recover for 1 request",
  url: "/api/payments",
  methods: ["POST"],
  protocols: ["rest"],
  type: "http-error",
  priority: 20,
  httpError: {
    status: 503,
    headers: { "retry-after": "5" },
    body: { error: "Payment gateway temporarily unavailable" },
    consecutiveFailures: 2,
    recoveryAfter: 1
  }
});
```

---

## 4. Malformed Response Simulation

Supports all 8 corruption modes without ever mutating stored recordings:

- `"invalid-json"` — corrupts JSON syntax (`content-type: application/json`)
- `"empty"` — replaces payload with `""`
- `"truncated"` — truncates by `truncateBytes` or `truncateRatio`
- `"missing-fields"` — strips specified `fields` (or first key) recursively
- `"wrong-types"` — swaps field types (`number` -> `"NaN_CORRUPTED"`, `string` -> number, `boolean` -> string, array/object swaps)
- `"unexpected-structure"` — wraps/replaces response schema (supports custom `payload`)
- `"invalid-headers"` — injects malformed headers (`x-mrh-malformed-header`, `content-encoding: unknown-invalid-codec`, or custom `headers`)
- `"unexpected-content-type"` — switches `content-type` (default `text/html; charset=utf-8` or custom `contentType`)

Compatible across **REST**, **JSON-RPC 2.0**, **GraphQL**, **WebSocket**, and **SSE** streams.

---

## 5. Seeded Determinism & Parallel Test Safety

Each `MockReplayEngine` owns an isolated `ChaosEngine` and `SeededRandom` instance (Mulberry32 + FNV-1a). Setting `seed: "ci-run-42"` reproduces the exact same failure sequence across local machines and parallel CI workers with zero shared global state:

```ts
harness.setChaosSeed("ci-run-42");
harness.resetChaos(); // resets PRNG state, scenario counters, stats, and events
```

See the runnable example in [`examples/chaos-engineering/run-example.mjs`](../examples/chaos-engineering/run-example.mjs).
