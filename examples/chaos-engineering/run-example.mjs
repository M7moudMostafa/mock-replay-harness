import {
  MockReplayChaosError,
  MockReplayEngine,
  installFetchHarness
} from "../../dist/esm/index.js";

/**
 * Runnable Chaos Engineering example demonstrating:
 * 1. Deterministic seeded fault injection (reproducible across CI runs)
 * 2. HTTP 503 error injection with consecutiveFailures + recoveryAfter
 * 3. Malformed response simulation (missing-fields) without mutating stored fixtures
 * 4. Network failure injection (connection-reset) & custom network profiles
 */
export async function runChaosEngineeringExample() {
  const engine = new MockReplayEngine({
    mode: "replay",
    fixtures: [
      {
        signature: "GET::/api/orders::null",
        recordedAt: "2026-01-01T00:00:00.000Z",
        request: { method: "GET", url: "/api/orders", headers: {}, body: null },
        response: {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "application/json" },
          body: { orderId: "ord-100", customer: "Ada", total: 99.5 },
          contentType: "application/json"
        }
      }
    ],
    chaos: {
      enabled: true,
      seed: "ci-chaos-run-42",
      networkProfile: { name: "edge-fast", requestLatencyMs: 5, responseLatencyMs: 5 }
    }
  });

  const uninstall = installFetchHarness(engine);

  try {
    // 1. Transient HTTP 503 outage for 2 consecutive requests, then automatic recovery
    const outage = engine.addChaosScenario({
      name: "orders-503-outage",
      description: "Fail twice with 503 Service Unavailable, then recover",
      url: "/api/orders",
      methods: ["GET"],
      type: "http-error",
      httpError: {
        status: 503,
        body: { error: "Upstream orders service unavailable" },
        consecutiveFailures: 2,
        recoveryAfter: 1
      }
    });

    const first = await fetch("/api/orders");
    const second = await fetch("/api/orders");
    const recovered = await fetch("/api/orders");
    const recoveredBody = await recovered.json();

    // 2. Malformed response simulation (missing required field `total`)
    engine.removeChaosScenario(outage.id);
    engine.addChaosScenario({
      name: "orders-missing-total",
      url: "/api/orders",
      type: "malformed-response",
      malformed: { type: "missing-fields", fields: ["total"] }
    });
    const malformedRes = await fetch("/api/orders");
    const malformedBody = await malformedRes.json();

    // 3. Sudden connection reset network failure
    engine.chaos.clearScenarios();
    engine.addChaosScenario({
      name: "orders-reset",
      url: "/api/orders",
      type: "network-failure",
      networkFailure: "connection-reset"
    });
    let networkFailureCode = "";
    try {
      await fetch("/api/orders");
    } catch (err) {
      if (err instanceof MockReplayChaosError) {
        networkFailureCode = err.failureCode || err.faultType;
      }
    }

    return {
      outageStatuses: [first.status, second.status, recovered.status],
      recoveredBody,
      malformedBody,
      networkFailureCode,
      stats: engine.getChaosStats()
    };
  } finally {
    uninstall();
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"))) {
  const result = await runChaosEngineeringExample();
  console.log(JSON.stringify(result, null, 2));
}
