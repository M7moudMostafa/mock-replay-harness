/**
 * Runnable example: Vitest Testing Harness, Strict Mode & Node.js Offline Replay.
 *
 * Run with: node examples/vitest-testing/run-example.mjs
 */
import assert from "node:assert/strict";
import { MockReplayStrictError, withMockReplay } from "../../dist/esm/vitest/index.js";

export async function runVitestTestingExample() {
  const recordedFixtures = [
    {
      signature: "GET::https://api.example.com/orders::null",
      recordedAt: "2026-12-23T00:00:00.000Z",
      sequenceIndex: 0,
      request: { method: "GET", url: "https://api.example.com/orders", headers: {}, body: null },
      response: {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: { orders: [{ id: "ord-1", total: 99 }] }
      }
    },
    {
      signature: "GRAPHQL::POST::https://api.example.com/graphql::query::GetProfile::{}",
      protocol: "graphql",
      recordedAt: "2026-12-23T00:00:00.000Z",
      sequenceIndex: 0,
      request: {
        method: "POST",
        url: "https://api.example.com/graphql",
        headers: { "content-type": "application/json" },
        body: { query: "query GetProfile { me { name } }" }
      },
      response: {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: { data: { me: { name: "Ada Lovelace" } } }
      }
    }
  ];

  const realtimeSessions = [
    {
      id: "ws-orders",
      kind: "websocket",
      signature: "WS::wss://api.example.com/ws/orders",
      url: "wss://api.example.com/ws/orders",
      events: [
        { seq: 0, offsetMs: 0, type: "open" },
        {
          seq: 1,
          offsetMs: 5,
          type: "message",
          direction: "incoming",
          dataType: "text",
          data: JSON.stringify({ event: "order.shipped", id: "ord-1" })
        }
      ]
    }
  ];

  const replayResult = await withMockReplay(
    {
      mode: "strict",
      ci: false,
      fixtures: recordedFixtures,
      realtimeSessions,
      strict: { failOnUnusedFixtures: true }
    },
    async (harness) => {
      const orders = await fetch("https://api.example.com/orders").then((r) => r.json());
      const profile = await fetch("https://api.example.com/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "query GetProfile {\n  me { name }\n}" })
      }).then((r) => r.json());

      const wsMessage = await new Promise((resolve) => {
        const ws = new WebSocket("wss://api.example.com/ws/orders");
        ws.onmessage = (ev) => {
          ws.close();
          resolve(JSON.parse(String(ev.data)));
        };
      });

      harness.assertRequested({ method: "GET", url: "/orders" }, { times: 1 });
      harness.assertRequested({ method: "POST", url: "/graphql" }, { times: 1 });
      harness.assertAllFixturesUsed();
      harness.assertRealtimeReplayed("websocket", 1);

      return { orders, profile, wsMessage, summary: harness.getSummary() };
    }
  );

  // Verify strict mode immediately rejects unexpected requests
  let strictErrorKind = null;
  await withMockReplay(
    { mode: "strict", ci: false, fixtures: recordedFixtures, verifyOnTeardown: false },
    async () => {
      try {
        await fetch("https://api.example.com/unexpected");
      } catch (err) {
        assert.ok(err instanceof MockReplayStrictError);
        strictErrorKind = err.kind;
      }
    }
  );

  assert.equal(strictErrorKind, "missing-fixture");
  return { ...replayResult, strictErrorKind };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runVitestTestingExample().then((res) => {
    console.log("Vitest testing example succeeded:", res);
  });
}
