/**
 * Runnable example: Custom Protocol Matcher & Custom Matching Rules.
 *
 * Run with: node examples/custom-matchers/run-example.mjs
 */
import assert from "node:assert/strict";
import { MockReplayEngine } from "../../dist/esm/index.js";

export async function runCustomMatchersExample() {
  const engine = new MockReplayEngine({
    mode: "record",
    matching: {
      // Custom rule: normalize versioned API prefixes (/v1/, /v2/) to /vN/
      rules: [
        {
          match: (req) => typeof req.url === "string" && /\/v\d+\//.test(req.url),
          transform: (req) => ({
            ...req,
            url: req.url.replace(/\/v\d+\//, "/vN/")
          })
        }
      ]
    },
    protocols: {
      // Custom protocol matcher for a header-routed RPC endpoint
      custom: [
        {
          name: "action-rpc",
          detect: (req) => Boolean(req.headers && req.headers["x-rpc-action"]),
          buildSignature: (req) =>
            `ACTION_RPC::${req.headers["x-rpc-action"]}::${JSON.stringify(req.body ?? null)}`,
          formatLabel: (req) => `ActionRPC: ${req.headers["x-rpc-action"]}`
        }
      ]
    }
  });

  await engine.record(
    { method: "GET", url: "/api/v1/catalog" },
    { status: 200, headers: {}, body: { items: ["alpha", "beta"] } }
  );

  await engine.record(
    {
      method: "POST",
      url: "/gateway",
      headers: { "X-RPC-Action": "Inventory.Reserve" },
      body: { sku: "SKU-42", qty: 1 }
    },
    { status: 200, headers: {}, body: { reserved: true, sku: "SKU-42" } }
  );

  engine.setMode("replay");

  // Matches /api/v2/catalog via the custom matching rule
  const v2Match = engine.findMatch({ method: "GET", url: "/api/v2/catalog" });
  assert.deepEqual(v2Match.entry.response.body, { items: ["alpha", "beta"] });

  // Matches custom protocol matcher
  const rpcMatch = engine.findMatch({
    method: "POST",
    url: "/gateway",
    headers: { "x-rpc-action": "Inventory.Reserve" },
    body: { sku: "SKU-42", qty: 1 }
  });
  assert.equal(rpcMatch.protocol, "action-rpc");
  assert.equal(rpcMatch.label, "ActionRPC: Inventory.Reserve");
  assert.equal(rpcMatch.entry.response.body.reserved, true);

  return { v2Match: v2Match.entry.response.body, rpcMatch: rpcMatch.entry.response.body };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCustomMatchersExample().then((res) => {
    console.log("Custom matchers example succeeded:", res);
  });
}
