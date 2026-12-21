import { describe, expect, it } from "vitest";
import {
  MockReplayConfigError,
  MockReplayEngine,
  createRequestMatcher,
  type CustomProtocolMatcherObject
} from "../src/core/index.js";

describe("Modular Smart Matching Engine & Diagnostics (v3.0.0)", () => {
  it("supports custom protocol matchers via config and runtime registerProtocol()", async () => {
    const trpcMatcher: CustomProtocolMatcherObject = {
      name: "trpc",
      detect(req) {
        return typeof req.url === "string" && req.url.includes("/trpc/");
      },
      buildSignature(req) {
        const proc = req.url.split("/trpc/")[1].split("?")[0];
        return `TRPC::${req.method}::${proc}::${JSON.stringify(req.body ?? null)}`;
      },
      formatLabel(req) {
        const proc = req.url.split("/trpc/")[1].split("?")[0];
        return `tRPC: ${proc}`;
      },
      explainDiff(incoming, candidate) {
        return [`custom diff for ${incoming.url} vs ${candidate.request.url}`];
      }
    };

    const engine = new MockReplayEngine({
      mode: "record",
      protocols: { custom: [trpcMatcher] }
    });

    expect(engine.listProtocols()).toContain("trpc");

    await engine.record(
      { method: "POST", url: "/trpc/user.byId?batch=1", body: { id: 7 } },
      { status: 200, headers: {}, body: { result: { data: { id: 7, name: "Ada" } } } }
    );

    engine.setMode("replay");
    const hit = engine.findMatch<{ result: { data: { id: number; name: string } } }>({
      method: "POST",
      url: "/trpc/user.byId?batch=1&_t=999",
      body: { id: 7 }
    });
    expect(hit.protocol).toBe("trpc");
    expect(hit.label).toBe("tRPC: user.byId");
    expect(hit.entry!.response.body.result.data.name).toBe("Ada");

    engine.registerProtocol({
      name: "soap",
      detect: (req) => Boolean(req.headers && (req.headers as Record<string, string>).soapaction),
      buildSignature: (req) => `SOAP::${(req.headers as Record<string, string>).soapaction}`
    });
    expect(engine.listProtocols()[0]).toBe("soap");
    expect(
      engine.computeSignature({
        method: "POST",
        url: "/soap",
        headers: { SOAPAction: "GetWeather" }
      })
    ).toBe("SOAP::GetWeather");
  });

  it("supports custom matching rules (request transforms and signature overrides)", () => {
    const matcher = createRequestMatcher({
      matching: {
        rules: [
          {
            match: (req) => /\/v\d+\//.test(req.url),
            transform: (req) => ({
              ...req,
              url: req.url.replace(/\/v\d+\//, "/vN/")
            })
          },
          {
            match: (req) => req.url === "/health-ping",
            signature: () => "CUSTOM::HEALTH"
          }
        ]
      }
    });

    expect(matcher.computeSignature({ method: "GET", url: "/v1/catalog" })).toBe(
      matcher.computeSignature({ method: "GET", url: "/v2/catalog" })
    );
    expect(matcher.computeSignature({ method: "GET", url: "/health-ping" })).toBe("CUSTOM::HEALTH");
  });

  it("produces rich miss diagnostics for REST, scenario mismatches, and empty stores", async () => {
    const emptyEngine = new MockReplayEngine({ mode: "replay" });
    const emptyDiag = emptyEngine.explainMiss({ method: "GET", url: "/api/users" });
    expect(emptyDiag.closestMatches).toEqual([]);
    expect(emptyDiag.hint).toContain("No fixtures are currently loaded");

    const engine = new MockReplayEngine({ mode: "record" });
    await engine.record(
      { method: "GET", url: "/api/users?role=admin" },
      { status: 200, headers: {}, body: { users: ["Ada"] } }
    );
    await engine.record(
      { method: "GET", url: "/api/orders" },
      { status: 200, headers: {}, body: { orders: [] } },
      5,
      { scenario: "empty" }
    );

    engine.setMode("replay");

    const queryMiss = engine.findMatch({ method: "GET", url: "/api/users?role=guest" });
    expect(queryMiss.entry).toBeNull();
    expect(queryMiss.diagnostics!.closestMatches).toHaveLength(1);
    expect(queryMiss.diagnostics!.closestMatches[0].reasons[0]).toContain("different query params");

    const methodMiss = engine.findMatch({ method: "POST", url: "/api/users?role=admin" });
    expect(methodMiss.entry).toBeNull();
    expect(methodMiss.diagnostics!.closestMatches[0].reasons[0]).toContain("different HTTP method");

    const scenarioMiss = engine.findMatch({ method: "GET", url: "/api/orders" });
    expect(scenarioMiss.entry).toBeNull();
    expect(scenarioMiss.diagnostics!.hint).toContain("empty");
  });

  it("validates unsupported protocol keys and invalid custom matcher definitions clearly", () => {
    expect(
      () => new MockReplayEngine({ protocols: { grpc: true } as unknown as Record<string, unknown> })
    ).toThrow(MockReplayConfigError);
    expect(
      () =>
        new MockReplayEngine({
          protocols: { graphql: { matchQuery: "invalid" as "always" } }
        })
    ).toThrow(MockReplayConfigError);
    expect(
      () =>
        new MockReplayEngine({
          protocols: { custom: [{ name: "bad" } as CustomProtocolMatcherObject] }
        })
    ).toThrow(MockReplayConfigError);
  });
});
