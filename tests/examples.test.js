import { describe, expect, it } from "vitest";
import { runCustomMatchersExample } from "../examples/custom-matchers/run-example.mjs";
import { runMultiProtocolExample } from "../examples/multi-protocol-and-realtime/run-example.mjs";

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
});
