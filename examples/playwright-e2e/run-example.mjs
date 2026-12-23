/**
 * Runnable example: Playwright E2E Harness & Fixture Verification.
 *
 * Run with: node examples/playwright-e2e/run-example.mjs
 */
import assert from "node:assert/strict";
import { createPlaywrightFixture } from "../../dist/esm/playwright/index.js";

function createSimulatedPage() {
  const routes = [];
  return {
    async route(pattern, handler) {
      routes.push({ pattern, handler });
    },
    async unroute(_pattern, handler) {
      const idx = routes.findIndex((r) => r.handler === handler);
      if (idx >= 0) routes.splice(idx, 1);
    },
    async request(url, method = "GET", headers = {}, postData = null) {
      let outcome = null;
      const route = {
        request: () => ({
          url: () => url,
          method: () => method,
          headers: () => headers,
          postData: () => postData
        }),
        continue: async () => {
          outcome = { action: "continue" };
        },
        abort: async (code) => {
          outcome = { action: "abort", code };
        },
        fulfill: async (payload) => {
          outcome = { action: "fulfill", payload };
        },
        fetch: async () => {
          throw new Error("Live network disabled in strict offline E2E replay!");
        }
      };
      await routes[routes.length - 1].handler(route);
      return outcome;
    }
  };
}

export async function runPlaywrightE2EExample() {
  const page = createSimulatedPage();
  const fixture = createPlaywrightFixture({
    mode: "strict",
    ci: true,
    include: ["https://shop.example.com"],
    fixtures: [
      {
        signature: 'POST::https://shop.example.com/api/checkout::{"sku":"PRO-1"}',
        recordedAt: "2026-12-23T00:00:00.000Z",
        sequenceIndex: 0,
        request: {
          method: "POST",
          url: "https://shop.example.com/api/checkout",
          headers: { "content-type": "application/json" },
          body: { sku: "PRO-1" }
        },
        response: {
          status: 201,
          statusText: "Created",
          headers: { "content-type": "application/json" },
          body: { orderId: "ord-42", confirmed: true }
        }
      }
    ],
    realtimeSessions: [
      {
        id: "sse-checkout",
        kind: "sse",
        signature: "SSE::https://shop.example.com/events",
        url: "https://shop.example.com/events",
        events: [
          { seq: 0, offsetMs: 0, type: "open" },
          {
            seq: 1,
            offsetMs: 0,
            type: "event",
            eventType: "receipt",
            lastEventId: "evt-1",
            data: '{"orderId":"ord-42"}'
          }
        ]
      }
    ]
  });

  let checkoutBody = null;
  let sseBody = "";

  await fixture(
    { page },
    async (mockReplay) => {
      const checkout = await page.request(
        "https://shop.example.com/api/checkout",
        "POST",
        { "content-type": "application/json" },
        JSON.stringify({ sku: "PRO-1" })
      );
      assert.equal(checkout.action, "fulfill");
      checkoutBody = JSON.parse(checkout.payload.body);

      const sse = await page.request("https://shop.example.com/events", "GET", {
        Accept: "text/event-stream"
      });
      assert.equal(sse.action, "fulfill");
      sseBody = sse.payload.body;

      mockReplay.assertRequested({ method: "POST", url: "/api/checkout" }, { times: 1 });
      mockReplay.assertAllFixturesUsed();
      mockReplay.assertRealtimeReplayed("sse", 1);
    },
    { titlePath: ["Checkout", "completes order offline"], parallelIndex: 0, status: "passed" }
  );

  return { checkoutBody, sseBody };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runPlaywrightE2EExample().then((res) => {
    console.log("Playwright E2E example succeeded:", res);
  });
}
