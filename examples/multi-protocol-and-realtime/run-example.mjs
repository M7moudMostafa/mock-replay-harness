/**
 * Runnable real-world example: Multi-Protocol (REST + JSON-RPC 2.0 + GraphQL)
 * and Real-Time (WebSocket + SSE) deterministic offline replay.
 *
 * Run with: node examples/multi-protocol-and-realtime/run-example.mjs
 */
import assert from "node:assert/strict";
import { MockReplayEngine, RealtimeScheduler, installFetchHarness } from "../../dist/esm/index.js";

export async function runMultiProtocolExample() {
  const originalFetch = globalThis.fetch;
  const logs = [];

  // 1. Seed / record REST, JSON-RPC 2.0, and GraphQL fixtures
  const engine = new MockReplayEngine({
    mode: "record",
    logging: {
      enabled: true,
      level: "info",
      writer: (_level, msg) => logs.push(msg)
    }
  });

  await engine.record(
    { method: "GET", url: "http://api.local/api/users" },
    { status: 200, statusText: "OK", headers: {}, body: { users: [{ id: 1, name: "Ada" }] } }
  );

  await engine.record(
    {
      method: "POST",
      url: "http://api.local/rpc",
      body: { jsonrpc: "2.0", method: "getDeviceInfo", params: { unit: "tv-1" }, id: 1 }
    },
    {
      status: 200,
      statusText: "OK",
      headers: {},
      body: { jsonrpc: "2.0", result: { model: "Cinema-4K", unit: "tv-1" }, id: 1 }
    }
  );

  await engine.record(
    {
      method: "POST",
      url: "http://api.local/graphql",
      body: {
        query: "query GetMovies($genre: String) { movies(genre: $genre) { id title } }",
        variables: { genre: "sci-fi" }
      }
    },
    {
      status: 200,
      statusText: "OK",
      headers: {},
      body: { data: { movies: [{ id: "1", title: "Arrival" }] } }
    }
  );

  // 2. Switch to offline replay mode
  engine.setMode("replay");
  const uninstall = installFetchHarness(engine);

  try {
    // REST replay
    const users = await (await fetch("http://api.local/api/users")).json();
    assert.deepEqual(users, { users: [{ id: 1, name: "Ada" }] });

    // JSON-RPC replay with a completely different dynamic request ID
    const rpc = await (
      await fetch("http://api.local/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "getDeviceInfo",
          params: { unit: "tv-1" },
          id: "dynamic-req-99"
        })
      })
    ).json();
    assert.equal(rpc.id, "dynamic-req-99");
    assert.equal(rpc.result.model, "Cinema-4K");

    // GraphQL replay with reformatted query & comments
    const gql = await (
      await fetch("http://api.local/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query:
            "# reformatted\nquery GetMovies($genre: String) {\n  movies(genre: $genre) { id, title }\n}",
          variables: { genre: "sci-fi" }
        })
      })
    ).json();
    assert.equal(gql.data.movies[0].title, "Arrival");

    // 3. Time-aware deterministic real-time replay (instant playback)
    const realtimeEvents = [];
    await new Promise((resolve) => {
      const scheduler = new RealtimeScheduler(
        [
          { seq: 0, type: "open", offsetMs: 0 },
          {
            seq: 1,
            type: "message",
            offsetMs: 250,
            data: JSON.stringify({ ticker: "MRH", price: 42 })
          },
          {
            seq: 2,
            type: "message",
            offsetMs: 750,
            data: JSON.stringify({ ticker: "MRH", price: 45 })
          },
          { seq: 3, type: "close", offsetMs: 1000, code: 1000 }
        ],
        {
          timing: "instant",
          onEvent: (ev) => realtimeEvents.push(ev),
          onComplete: resolve
        }
      );
      scheduler.start();
    });

    assert.equal(realtimeEvents.length, 4);
    assert.equal(JSON.parse(realtimeEvents[2].data).price, 45);

    return { users, rpc, gql, realtimeCount: realtimeEvents.length, logs };
  } finally {
    uninstall();
    globalThis.fetch = originalFetch;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runMultiProtocolExample().then((summary) => {
    console.log("Multi-protocol & real-time example succeeded:", {
      users: summary.users.users.length,
      rpcId: summary.rpc.id,
      gqlMovie: summary.gql.data.movies[0].title,
      realtimeEvents: summary.realtimeCount
    });
  });
}
