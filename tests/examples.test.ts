import { describe, expect, it } from "vitest";
import { runChaosEngineeringExample } from "../examples/chaos-engineering/run-example.mjs";
import { runCustomMatchersExample } from "../examples/custom-matchers/run-example.mjs";
import { runMultiProtocolExample } from "../examples/multi-protocol-and-realtime/run-example.mjs";
import { runPlaywrightE2EExample } from "../examples/playwright-e2e/run-example.mjs";
import { runVitestTestingExample } from "../examples/vitest-testing/run-example.mjs";

describe("Runnable Examples Verification", () => {
  it("executes examples/multi-protocol-and-realtime/run-example.mjs cleanly", async () => {
    const result = await runMultiProtocolExample();
    expect(result.users.users[0].name).toBe("Ada");
    expect(result.rpc.id).toBe("dynamic-req-99");
    expect(result.gql.data.movies[0].title).toBe("Arrival");
    expect(result.realtimeCount).toBe(4);
    expect(result.logs).toContain("[REPLAY] JSON-RPC: getDeviceInfo");
    expect(result.logs).toContain("[REPLAY] GraphQL: GetMovies");
  });

  it("executes examples/custom-matchers/run-example.mjs cleanly", async () => {
    const result = await runCustomMatchersExample();
    expect(result.v2Match).toEqual({ items: ["alpha", "beta"] });
    expect(result.rpcMatch).toEqual({ reserved: true, sku: "SKU-42" });
  });

  it("executes examples/vitest-testing/run-example.mjs cleanly", async () => {
    const result = await runVitestTestingExample();
    expect(result.orders.orders[0].id).toBe("ord-1");
    expect(result.profile.data.me.name).toBe("Ada Lovelace");
    expect(result.wsMessage.event).toBe("order.shipped");
    expect(result.strictErrorKind).toBe("missing-fixture");
  });

  it("executes examples/playwright-e2e/run-example.mjs cleanly", async () => {
    const result = await runPlaywrightE2EExample();
    expect(result.checkoutBody).toEqual({ orderId: "ord-42", confirmed: true });
    expect(result.sseBody).toContain("event: receipt");
  });

  it("executes examples/chaos-engineering/run-example.mjs cleanly", async () => {
    const result = await runChaosEngineeringExample();
    expect(result.outageStatuses).toEqual([503, 503, 200]);
    expect(result.recoveredBody.orderId).toBe("ord-100");
    expect(result.malformedBody.total).toBeUndefined();
    expect(result.networkFailureCode).toBe("ECONNRESET");
    expect(result.stats.totalInjected).toBeGreaterThanOrEqual(4);
  });
});
