# Playwright E2E Testing Example

Demonstrates deterministic, offline end-to-end testing with `mock-replay-harness/playwright`:

- Zero-dependency `test.extend({ mockReplay: createPlaywrightFixture(...) })` fixture
- Parallel worker isolation (automatic per-test fixture paths via `testInfo`)
- Automatic CI strict mode (`MOCK_REPLAY_MODE=strict`, read-only fixtures, zero live backend)
- REST, JSON-RPC 2.0, GraphQL, SSE, and WebSocket routing

## Playwright Fixture Setup (`e2e/fixtures.ts`)

```ts
import { test as base } from "@playwright/test";
import { createPlaywrightFixture } from "mock-replay-harness/playwright";

export const test = base.extend({
  mockReplay: createPlaywrightFixture({
    fixturesDir: "./fixtures/e2e",
    include: ["/api", "/graphql", "/rpc", "/events", "/ws"],
    strict: {
      blockPassthrough: false,
      failOnUnusedFixtures: false
    }
  })
});

export { expect } from "@playwright/test";
```

## Playwright Spec (`e2e/checkout.spec.ts`)

```ts
import { expect, test } from "./fixtures";

test("completes checkout completely offline", async ({ page, mockReplay }) => {
  await page.goto("http://localhost:5173/checkout");
  await page.getByRole("button", { name: "Place Order" }).click();
  await expect(page.getByText("Order confirmed")).toBeVisible();

  mockReplay.assertRequested({ method: "POST", url: "/api/checkout" }, { times: 1 });
  mockReplay.assertNoStrictViolations();
});
```

## Recording Locally & Replaying in CI

```bash
# Record fixtures locally against your backend
MOCK_REPLAY_MODE=record npx playwright test

# Replay 100% offline with strict enforcement in CI
CI=true MOCK_REPLAY_MODE=strict npx playwright test --workers=4
```

## Run Standalone Verification

```bash
node examples/playwright-e2e/run-example.mjs
```
