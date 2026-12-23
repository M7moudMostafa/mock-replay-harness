# Vitest Automated Testing & Strict Mode Example

Demonstrates deterministic offline unit and integration testing with `mock-replay-harness/vitest`:

- Scoped isolated tests with `withMockReplay()`
- Suite-level `setupMockReplay()` and `test.extend({ mockReplay: createVitestFixture(...) })`
- Strict mode enforcement (`MockReplayStrictError`) catching missing fixtures, request mismatches, and sequence exhaustion
- Pure Node.js REST, JSON-RPC 2.0, GraphQL, WebSocket, and SSE replay without browser dependencies
- Reusable assertions (`assertRequested`, `assertAllFixturesUsed`, `mockReplayMatchers`)

## Vitest Suite Usage

```ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerMockReplayMatchers, setupMockReplay } from "mock-replay-harness/vitest";

registerMockReplayMatchers(expect);

describe("Orders API (Offline Strict Mode)", () => {
  const mock = setupMockReplay({
    hooks: { beforeEach, afterEach },
    fixturesDir: "./fixtures/orders",
    mode: "strict",
    strict: { failOnUnusedFixtures: true }
  });

  it("loads orders deterministically with zero live backend", async () => {
    const res = await fetch("https://api.example.com/orders");
    expect(res.status).toBe(200);
    mock.assertRequested({ method: "GET", url: "/orders" }, { times: 1 });
    mock.assertNoStrictViolations();
  });
});
```

## Run Standalone Verification

```bash
node examples/vitest-testing/run-example.mjs
```
