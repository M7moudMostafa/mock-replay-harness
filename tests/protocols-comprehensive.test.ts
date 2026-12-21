import { describe, expect, it } from "vitest";
import {
  MockReplayEngine,
  adaptJsonRpcResponse,
  canonicalizeGraphQLQuery,
  createGraphQLProtocolMatcher,
  createJsonRpcProtocolMatcher,
  createProtocolRegistry,
  createRestProtocolMatcher,
  detectGraphQLRequest,
  detectJsonRpcRequest,
  parseGraphQLDocument,
  type FixtureEntry
} from "../src/core/index.js";

describe("REST Protocol Matcher Edge Cases (rest.ts)", () => {
  it("handles unparseable URL labels and all explainDiff branches", () => {
    const rest = createRestProtocolMatcher();
    expect(rest.formatLabel({ url: "http://[::1" })).toBe("GET http://[::1");

    const candidate: FixtureEntry = {
      signature: 'POST::/api/items::{"a":1}',
      recordedAt: "2026-01-01T00:00:00Z",
      request: { method: "POST", url: "/api/items", headers: {}, body: { a: 1 } },
      response: { status: 200, headers: {}, body: null }
    };

    const diffUrlBody = rest.explainDiff(
      { method: "POST", url: "/api/other", body: { a: 2 } },
      candidate
    );
    expect(diffUrlBody.some((r) => r.includes("different URL"))).toBe(true);
    expect(diffUrlBody.some((r) => r.includes("different request body"))).toBe(true);

    const diffHeadersOnly = rest.explainDiff(
      { method: "POST", url: "/api/items", body: { a: 1 } },
      candidate
    );
    expect(diffHeadersOnly).toEqual(["different matched headers or scenario/session"]);
  });
});

describe("JSON-RPC Protocol Matcher Edge Cases (jsonrpc.ts)", () => {
  it("handles endpoints filter, adaptJsonRpcResponse edge cases, notification batches, and explainDiff variants", () => {
    expect(detectJsonRpcRequest(null).matched).toBe(false);
    expect(
      detectJsonRpcRequest(
        { method: "POST", url: "/other", body: { jsonrpc: "2.0", method: "a", id: 1 } },
        { endpoints: ["/rpc"] }
      ).matched
    ).toBe(false);
    expect(
      detectJsonRpcRequest(
        { method: "POST", url: "", body: { jsonrpc: "2.0", method: "a", id: 1 } },
        { endpoints: ["/rpc"] }
      ).matched
    ).toBe(false);

    const baseEntry: FixtureEntry = {
      signature: "sig",
      recordedAt: "2026-01-01T00:00:00Z",
      request: {
        method: "POST",
        url: "/rpc",
        headers: {},
        body: { jsonrpc: "2.0", method: "a", id: 1 }
      },
      response: { status: 200, headers: {}, body: { jsonrpc: "2.0", result: 1, id: 1 } }
    };

    // syncResponseId: false, non-rpc input, null body, notification input
    expect(adaptJsonRpcResponse(baseEntry, baseEntry.request, { syncResponseId: false })).toBe(
      baseEntry
    );
    expect(adaptJsonRpcResponse(baseEntry, { method: "GET", url: "/x" })).toBe(baseEntry);
    expect(
      adaptJsonRpcResponse(
        { ...baseEntry, response: { status: 204, headers: {}, body: null } },
        baseEntry.request
      ).response.body
    ).toBeNull();
    expect(
      adaptJsonRpcResponse(baseEntry, {
        method: "POST",
        url: "/rpc",
        body: { jsonrpc: "2.0", method: "a" }
      })
    ).toBe(baseEntry);

    // Batch adapt: non-array response, non-rpc item, positional fallback when recorded request doesn't match length
    const batchInput = {
      method: "POST",
      url: "/rpc",
      body: [
        { jsonrpc: "2.0", method: "a", id: "new-1" },
        { jsonrpc: "2.0", method: "b", id: "new-2" }
      ]
    };
    const nonArrayBatchEntry: FixtureEntry = {
      ...baseEntry,
      response: { status: 200, headers: {}, body: { notArray: true } }
    };
    expect(adaptJsonRpcResponse(nonArrayBatchEntry, batchInput)).toBe(nonArrayBatchEntry);

    const positionalBatchEntry: FixtureEntry = {
      ...baseEntry,
      request: { method: "POST", url: "/rpc", headers: {}, body: null },
      response: {
        status: 200,
        headers: {},
        body: [
          "non-object",
          { jsonrpc: "2.0", result: 1, id: "old-1" },
          { jsonrpc: "2.0", result: 2, id: "old-2" },
          { jsonrpc: "2.0", result: 3, id: "extra" }
        ]
      }
    };
    const adaptedPos = adaptJsonRpcResponse(positionalBatchEntry, batchInput);
    expect(adaptedPos.response.body).toEqual([
      "non-object",
      { jsonrpc: "2.0", result: 1, id: "new-1" },
      { jsonrpc: "2.0", result: 2, id: "new-2" },
      { jsonrpc: "2.0", result: 3, id: "extra" }
    ]);

    // Matcher methods when disabled or non-matching
    const disabledMatcher = createJsonRpcProtocolMatcher({ enabled: false });
    expect(
      disabledMatcher.detect({
        method: "POST",
        url: "/rpc",
        body: { jsonrpc: "2.0", method: "a", id: 1 }
      }).matched
    ).toBe(false);

    const matcher = createJsonRpcProtocolMatcher();
    expect(matcher.normalize({ url: "/not-rpc" }).body).toBeNull();
    expect(matcher.formatLabel({ url: "" })).toBe("JSON-RPC: /");
    expect(matcher.getMetadata({ url: "/not-rpc" })).toEqual({ protocol: "json-rpc" });

    // Large batch label (>3 methods)
    const bigBatch = {
      method: "POST",
      url: "/rpc",
      body: [
        { jsonrpc: "2.0", method: "m1", id: 1 },
        { jsonrpc: "2.0", method: "m2", id: 2 },
        { jsonrpc: "2.0", method: "m3", id: 3 },
        { jsonrpc: "2.0", method: "m4", id: 4 }
      ]
    };
    expect(matcher.formatLabel(bigBatch)).toContain(", ...");
    expect(matcher.getMetadata(bigBatch).batchSize).toBe(4);

    // resolveBatchFallback: disabled, non-batch, notification-only batch (found & not found)
    const noBatchMatcher = createJsonRpcProtocolMatcher({ resolveBatchFromIndividual: false });
    expect(noBatchMatcher.resolveBatchFallback!(bigBatch, () => null)).toBeNull();
    expect(
      matcher.resolveBatchFallback!(
        { method: "POST", url: "/rpc", body: { jsonrpc: "2.0", method: "a", id: 1 } },
        () => null
      )
    ).toBeNull();

    const notifyOnlyBatch = {
      method: "POST",
      url: "/rpc",
      body: [{ jsonrpc: "2.0", method: "n1" }]
    };
    expect(matcher.resolveBatchFallback!(notifyOnlyBatch, () => null)).toBeNull();
    expect(
      matcher.resolveBatchFallback!(notifyOnlyBatch, () => ({
        entry: { response: { status: 204, headers: {}, body: null } }
      }))?.status
    ).toBe(204);

    // Mixed batch with notification + call
    const mixedBatch = {
      method: "POST",
      url: "/rpc",
      body: [
        { jsonrpc: "2.0", method: "n1" },
        { jsonrpc: "2.0", method: "c1", id: 7 }
      ]
    };
    const mixedReply = matcher.resolveBatchFallback!(mixedBatch, (sub) => {
      const b = sub.body as { method: string };
      if (b.method === "n1") return null;
      return {
        entry: {
          response: { status: 200, headers: {}, body: { jsonrpc: "2.0", result: "ok", id: 1 } }
        }
      };
    });
    expect(mixedReply?.body).toEqual([{ jsonrpc: "2.0", result: "ok", id: 7 }]);

    // explainDiff branches
    const restEntry: FixtureEntry = {
      signature: "GET::/a::null",
      recordedAt: "2026-01-01T00:00:00Z",
      request: { method: "GET", url: "/a", headers: {}, body: null },
      response: { status: 200, headers: {}, body: null }
    };
    expect(matcher.explainDiff(baseEntry.request, restEntry)[0]).toContain("instead of json-rpc");

    const diffUrlMethodNotify = matcher.explainDiff(
      { method: "POST", url: "/rpc2", body: { jsonrpc: "2.0", method: "b" } },
      baseEntry
    );
    expect(diffUrlMethodNotify.some((r) => r.includes("different endpoint URL"))).toBe(true);
    expect(diffUrlMethodNotify.some((r) => r.includes("different JSON-RPC method"))).toBe(true);
    expect(diffUrlMethodNotify.some((r) => r.includes("notification mismatch"))).toBe(true);

    // Single vs batch
    expect(matcher.explainDiff(bigBatch, baseEntry)[0]).toContain("batch mismatch");
    // Batch vs single
    const batchEntry: FixtureEntry = {
      ...baseEntry,
      request: { ...baseEntry.request, body: [{ jsonrpc: "2.0", method: "m1", id: 1 }] }
    };
    expect(matcher.explainDiff(baseEntry.request, batchEntry)[0]).toContain("batch mismatch");
    // Different batch size
    expect(matcher.explainDiff(bigBatch, batchEntry)[0]).toContain("different batch size");
    // Same batch size, different content
    expect(
      matcher.explainDiff(
        { method: "POST", url: "/rpc", body: [{ jsonrpc: "2.0", method: "m2", id: 1 }] },
        batchEntry
      )[0]
    ).toContain("different JSON-RPC batch methods or params");
    // Identical single -> matched headers/id/scenario fallback
    expect(matcher.explainDiff(baseEntry.request, baseEntry)[0]).toContain(
      "different matched headers"
    );
  });
});

describe("GraphQL Protocol Matcher Edge Cases (graphql.ts)", () => {
  it("covers lexer/parser edge cases (unmatched tokens, escaped quotes, block quotes, numbers, directives, invalid starts)", () => {
    // Non-string / empty
    expect(parseGraphQLDocument(123 as unknown as string).valid).toBe(false);
    expect(canonicalizeGraphQLQuery(123 as unknown as string)).toBe("");
    expect(canonicalizeGraphQLQuery("  not   valid  ")).toBe("not valid");

    // Unbalanced closing delimiters
    expect(parseGraphQLDocument("}").valid).toBe(false);
    expect(parseGraphQLDocument("query Q) { a }").valid).toBe(false);
    expect(parseGraphQLDocument("query Q] { a }").valid).toBe(false);

    // Escaped block string triple-quotes & escaped standard string quotes & numbers & brackets
    const complexDoc = parseGraphQLDocument(`
      query Q($a: [Int!] = [-1, 0, 3.14e+2]) @dir {
        field(s: "a\\"b", b: """x\\"""y""") {
          nested
        }
      }
    `);
    expect(complexDoc.valid).toBe(true);
    expect(complexDoc.canonical).toContain('"""x\\"""y"""');

    // Invalid number, invalid char, unterminated standard string at EOF, invalid top-level token, fragment only, awaitingBody at EOF
    expect(parseGraphQLDocument("query Q { a(x: -) }").valid).toBe(false);
    expect(parseGraphQLDocument("query Q { a(x: ?) }").valid).toBe(false);
    expect(parseGraphQLDocument('query Q { a(x: "eof').valid).toBe(false);
    expect(parseGraphQLDocument("invalid { a }").valid).toBe(false);
    expect(parseGraphQLDocument("fragment F on T { id }").valid).toBe(false);
    expect(parseGraphQLDocument("query Q { a } query Trailing").valid).toBe(false);
    expect(parseGraphQLDocument("query Q { a } (").valid).toBe(false);
    expect(parseGraphQLDocument("query Q { a } [").valid).toBe(false);

    // Space rules between string + name, ) + name, ] + name
    const spacedDoc = parseGraphQLDocument(`query Q { a(x: "hi" y: [1] z: (2)) { id } }`);
    expect(spacedDoc.valid).toBe(true);
  });

  it("covers detectGraphQLRequest transports, persisted queries, matchQuery modes, batch fallback, and explainDiff", () => {
    expect(detectGraphQLRequest(null).matched).toBe(false);
    expect(
      detectGraphQLRequest(
        { method: "POST", url: "/other", body: { query: "{ a }" } },
        { endpoints: ["/graphql"] }
      ).matched
    ).toBe(false);
    expect(
      detectGraphQLRequest(
        { method: "POST", url: "", body: { query: "{ a }" } },
        { endpoints: ["/graphql"] }
      ).matched
    ).toBe(false);

    // GET with extensions (valid & invalid JSON), invalid URL, invalid string variables
    const getApq = detectGraphQLRequest({
      method: "GET",
      url: `/graphql?extensions=${encodeURIComponent(JSON.stringify({ persistedQuery: { sha256Hash: "h1" } }))}&variables=not-json`
    });
    expect(getApq.matched).toBe(true);
    expect(getApq.operations![0].variables).toBe("not-json");

    expect(detectGraphQLRequest({ method: "GET", url: "/graphql?extensions={bad" }).matched).toBe(
      false
    );
    expect(detectGraphQLRequest({ method: "GET", url: "http://[::1?query={a}" }).matched).toBe(
      false
    );

    // POST application/graphql with query params (valid and invalid URL) and invalid query
    const rawWithParams = detectGraphQLRequest({
      method: "POST",
      url: "/graphql?operationName=MissingName&variables=%7B%22a%22%3A1%7D",
      headers: { "Content-Type": "application/graphql" },
      body: "query Actual { a }"
    });
    expect(rawWithParams.matched).toBe(true);
    expect(rawWithParams.operations![0].operationName).toBe("MissingName");

    const rawBadUrl = detectGraphQLRequest({
      method: "POST",
      url: "http://[::1?operationName=X",
      headers: { "Content-Type": "application/graphql" },
      body: "{ a }"
    });
    expect(rawBadUrl.matched).toBe(true);

    // Batch with invalid item -> not matched
    expect(
      detectGraphQLRequest({ method: "POST", url: "/graphql", body: [{ query: "{ a }" }, "bad"] })
        .matched
    ).toBe(false);

    // Disabled matcher, non-matching normalize/label/metadata, ignoreFormatting: false, matchQuery: "never"
    const disabled = createGraphQLProtocolMatcher({ enabled: false });
    expect(
      disabled.detect({ method: "POST", url: "/graphql", body: { query: "{ a }" } }).matched
    ).toBe(false);

    const rawMatcher = createGraphQLProtocolMatcher({
      ignoreFormatting: false,
      matchQuery: "never",
      resolveBatchFromIndividual: false
    });
    expect(rawMatcher.normalize({ url: "/nope" }).body).toBeNull();
    expect(rawMatcher.formatLabel({ url: "" })).toBe("GraphQL: /");
    expect(rawMatcher.getMetadata({ url: "/nope" })).toEqual({ protocol: "graphql" });
    // Anonymous APQ with matchQuery: "never" still includes persistedHash
    const apqAnonSig = rawMatcher.buildSignature({
      method: "POST",
      url: "/graphql",
      body: { extensions: { persistedQuery: { sha256Hash: "hash123" } } }
    });
    expect(apqAnonSig).toContain("hash123");
    // Named APQ with matchQuery: "always" uses persistedHash when query empty
    const alwaysMatcher = createGraphQLProtocolMatcher({ matchQuery: "always" });
    expect(
      alwaysMatcher.buildSignature({
        method: "POST",
        url: "/graphql",
        body: { operationName: "Op", extensions: { persistedQuery: { sha256Hash: "h2" } } }
      })
    ).toContain("h2");
    expect(
      rawMatcher.resolveBatchFallback!(
        { method: "POST", url: "/graphql", body: [{ query: "{ a }" }] },
        () => null
      )
    ).toBeNull();

    // Standard matcher: batch fallback non-batch, partial miss, labels (>3 ops & anonymous), metadata for batch
    const matcher = createGraphQLProtocolMatcher();
    expect(
      matcher.resolveBatchFallback!(
        { method: "POST", url: "/graphql", body: { query: "{ a }" } },
        () => null
      )
    ).toBeNull();
    expect(
      matcher.resolveBatchFallback!(
        { method: "POST", url: "/graphql", body: [{ query: "{ a }" }, { query: "{ b }" }] },
        () => null
      )
    ).toBeNull();

    const bigBatch = {
      method: "POST",
      url: "/graphql",
      body: [
        { query: "{ a }" },
        { query: "query B { b }" },
        { query: "mutation C { c }" },
        { query: "query D { d }" }
      ]
    };
    expect(matcher.formatLabel(bigBatch)).toContain(", ...");
    expect(matcher.formatLabel({ method: "POST", url: "/graphql", body: { query: "{ a }" } })).toBe(
      "GraphQL: query (anonymous)"
    );
    expect(matcher.getMetadata(bigBatch).batchSize).toBe(4);

    // explainDiff branches
    const restEntry: FixtureEntry = {
      signature: "GET::/a::null",
      recordedAt: "2026-01-01T00:00:00Z",
      request: { method: "GET", url: "/a", headers: {}, body: null },
      response: { status: 200, headers: {}, body: null }
    };
    const gqlEntry: FixtureEntry = {
      signature: "sig",
      recordedAt: "2026-01-01T00:00:00Z",
      request: {
        method: "POST",
        url: "/graphql",
        headers: {},
        body: { query: "query A { a }", variables: { x: 1 } }
      },
      response: { status: 200, headers: {}, body: { data: { a: 1 } } }
    };
    const anonEntry: FixtureEntry = {
      ...gqlEntry,
      request: { method: "POST", url: "/graphql", headers: {}, body: { query: "{ a }" } }
    };
    const batchEntry: FixtureEntry = {
      ...gqlEntry,
      request: { method: "POST", url: "/graphql", headers: {}, body: [{ query: "{ a }" }] }
    };

    expect(matcher.explainDiff(gqlEntry.request, restEntry)[0]).toContain("instead of graphql");
    const multiDiff = matcher.explainDiff(
      { method: "POST", url: "/gql2", body: { query: "mutation B { b }", variables: { x: 2 } } },
      gqlEntry
    );
    expect(multiDiff.some((r) => r.includes("different endpoint URL"))).toBe(true);
    expect(multiDiff.some((r) => r.includes("different operation type"))).toBe(true);
    expect(multiDiff.some((r) => r.includes("different operation name"))).toBe(true);

    expect(
      matcher.explainDiff({ method: "POST", url: "/graphql", body: { query: "{ b }" } }, anonEntry)
    ).toContain("different anonymous GraphQL selection query");
    expect(
      matcher.explainDiff(
        { method: "POST", url: "/graphql", body: { query: "{ a }", variables: { y: 1 } } },
        anonEntry
      )[0]
    ).toContain("different variables");
    expect(matcher.explainDiff(bigBatch, gqlEntry)[0]).toContain("batch mismatch");
    expect(matcher.explainDiff(gqlEntry.request, batchEntry)[0]).toContain("batch mismatch");
    expect(matcher.explainDiff(bigBatch, batchEntry)[0]).toContain("different GraphQL batch size");
    expect(
      matcher.explainDiff(
        { method: "POST", url: "/graphql", body: [{ query: "{ z }" }] },
        batchEntry
      )[0]
    ).toContain("different GraphQL batch operations or variables");
    expect(matcher.explainDiff(gqlEntry.request, gqlEntry)[0]).toContain(
      "different matched headers"
    );
  });
});

describe("Protocol Registry Edge Cases (protocols/index.ts)", () => {
  it("covers custom function matchers, object matcher aliases, custom rules, disabled REST fallback, and miss diagnostics", () => {
    const fnMatcher = (req: { url: string }) => (req.url === "/fn" ? "FN::/fn" : false);
    const objMatcher = {
      name: "alt",
      test: (req: { url: string }) => (req.url === "/alt" ? { matched: true } : false),
      normalize: (req: { url: string }) => ({
        method: "GET",
        url: req.url,
        headers: {},
        body: null
      }),
      computeSignature: (req: { url: string }) => `ALT::${req.url}`,
      adaptResponse: (entry: FixtureEntry) => entry,
      resolveBatchFallback: () => null,
      getMetadata: () => ({ customTag: "yes" })
    };
    const normOnlyMatcher = {
      name: "norm-only",
      detect: (req: { url: string }) => req.url === "/norm",
      normalize: (req: { url: string }) => ({
        method: "GET",
        url: req.url,
        headers: {},
        body: null
      })
    };

    const registry = createProtocolRegistry({
      protocols: {
        rest: false,
        jsonRpc: true,
        graphql: true,
        custom: [fnMatcher, objMatcher, normOnlyMatcher]
      }
    });

    // Function matcher methods
    expect(registry.computeSignature({ url: "/fn" })).toBe("FN::/fn");
    expect(registry.formatLabel({ url: "" })).toBe("GET /");
    expect(registry.formatLabel({ url: "/fn" })).toBe("Custom: GET /fn");
    expect(registry.getMetadata({ url: "/fn" })).toEqual({ protocol: "custom-1" });
    const fnWrapped = registry.detect({ url: "/fn" }).matcher;
    expect(fnWrapped.normalize({ url: "/fn" }).url).toBe("/fn");
    expect(fnWrapped.buildSignature({ url: "/fn" })).toBe("FN::/fn");
    expect(fnWrapped.buildSignature({ url: "/other" })).toBe("");
    expect(fnWrapped.explainDiff({ url: "/fn" }, {} as FixtureEntry)[0]).toContain("custom-1");

    // Object matcher methods
    expect(registry.computeSignature({ url: "/alt" })).toBe("ALT::/alt");
    expect(registry.formatLabel({ url: "/alt" })).toBe("alt: GET /alt");
    expect(registry.getMetadata({ url: "/alt" })).toEqual({ protocol: "alt", customTag: "yes" });
    const altWrapped = registry.detect({ url: "/alt" }).matcher;
    expect(altWrapped.adaptResponse!({} as FixtureEntry, { url: "/alt" })).toEqual({});
    expect(altWrapped.resolveBatchFallback!({ url: "/alt" }, () => null)).toBeNull();
    expect(altWrapped.explainDiff({ url: "/alt" }, {} as FixtureEntry)[0]).toContain(
      'matcher "alt"'
    );

    // Normalize-only matcher builds default signature
    expect(registry.computeSignature({ url: "/norm" })).toContain("NORM-ONLY::");

    // Fallback to REST when rest.enabled === false and no other matcher matches
    expect(registry.detect({ method: "GET", url: "/fallback" }).protocol).toBe("rest");

    // Custom rule function returning string signature, object transform, or void
    const reg2 = createProtocolRegistry();
    expect(
      reg2.computeSignature(
        { method: "GET", url: "/r" },
        {
          exact: false,
          ignoreQueryParams: [],
          ignoreBodyFields: [],
          ignoreHeaders: [],
          matchHeaders: [],
          ignorePaths: [],
          ignoreUuids: false,
          ignoreTimestamps: false,
          ignoreNonces: false,
          normalizeTrailingSlash: false,
          ignorePatterns: [],
          customMatchers: [],
          rules: [
            (req) => ({ ...req, url: "/transformed" }),
            () => undefined,
            (req) => (req.url === "/transformed" ? "RULE_SIG" : undefined)
          ]
        }
      )
    ).toBe("RULE_SIG");

    // explainMiss with signature override, session mismatch, partial path overlap, unparseable URL, and no overlap
    const engine = new MockReplayEngine({
      mode: "record",
      matching: {
        rules: [
          {
            match: (r) => r.url === "/override",
            signature: () => "OVR::1"
          }
        ]
      }
    });
    expect(engine.explainMiss({ method: "GET", url: "/override" }).signature).toBe("OVR::1");

    // Session mismatch diagnostics (same sig, different session)
    const sessCandidate: FixtureEntry = {
      signature: "GET::/private::null",
      recordedAt: "2026-01-01T00:00:00Z",
      sessionId: "sess-a",
      request: { method: "GET", url: "/private", headers: {}, body: null },
      response: { status: 200, headers: {}, body: null }
    };
    const protoCandidate: FixtureEntry = {
      signature: "JSONRPC::POST::/rpc::ping::null",
      protocol: "json-rpc",
      recordedAt: "2026-01-01T00:00:00Z",
      scenario: "other",
      request: {
        method: "POST",
        url: "/rpc",
        headers: {},
        body: { jsonrpc: "2.0", method: "ping", id: 1 }
      },
      response: { status: 200, headers: {}, body: null }
    };
    const sessMiss = reg2.explainMiss(
      { method: "GET", url: "/private" },
      [sessCandidate],
      undefined,
      {
        sessionId: "sess-b",
        scenario: "default"
      }
    );
    expect(sessMiss.closestMatches[0].reasons[0]).toContain("sess-a");
    const protoMiss = reg2.explainMiss(
      { method: "POST", url: "/rpc", body: { jsonrpc: "2.0", method: "ping", id: 2 } },
      [protoCandidate],
      undefined,
      { scenario: "default" }
    );
    expect(protoMiss.closestMatches[0].label).toContain("json-rpc");

    // Partial path overlap, duplicate signature dedupe, unparseable URLs, no overlap
    const partialCandidates: FixtureEntry[] = [
      {
        signature: "GET::/api/users/1::null",
        recordedAt: "2026-01-01T00:00:00Z",
        request: { method: "GET", url: "/api/users/1", headers: {}, body: null },
        response: { status: 200, headers: {}, body: null }
      },
      {
        signature: "GET::/api/users/1::null",
        recordedAt: "2026-01-01T00:00:01Z",
        request: { method: "GET", url: "/api/users/1", headers: {}, body: null },
        response: { status: 200, headers: {}, body: null }
      },
      {
        signature: "GET::http://[::1::null",
        recordedAt: "2026-01-01T00:00:01Z",
        request: { method: "GET", url: "http://[::1", headers: {}, body: null },
        response: { status: 200, headers: {}, body: null }
      }
    ];
    const partialMiss = reg2.explainMiss({ method: "GET", url: "/api/users" }, partialCandidates);
    expect(partialMiss.closestMatches).toHaveLength(1);

    const unparseableReg = createProtocolRegistry({
      protocols: {
        custom: [
          {
            name: "raw-url",
            detect: () => true,
            normalize: (req) => ({ method: "GET", url: req.url, headers: {}, body: null }),
            buildSignature: (req) => `RAW::${req.url}`
          }
        ]
      }
    });
    const unparseableMiss = unparseableReg.explainMiss(
      { method: "GET", url: "http://[::1/x" },
      partialCandidates
    );
    expect(unparseableMiss.closestMatches).toHaveLength(1);
    expect(unparseableMiss.closestMatches[0].protocol).toBe("raw-url");

    // Additional GraphQL, JSON-RPC, and Registry branch coverage
    // 1. GraphQL parser: operation keyword at EOF (no next token), anonymous keyword query, and keyword in variable/directive
    expect(parseGraphQLDocument("query").valid).toBe(false);
    expect(parseGraphQLDocument("query { a }").operations).toEqual([{ type: "query", name: null }]);
    const docWithKeywordArgs = parseGraphQLDocument(
      "query Q($query: String) @dir(fragment: 1) { field }"
    );
    expect(docWithKeywordArgs.valid).toBe(true);
    expect(docWithKeywordArgs.operations).toEqual([{ type: "query", name: "Q" }]);

    // 2. GraphQL persisted query with matchQuery:"always" and GET normalize without matchingCfg
    const gqlAlways = createGraphQLProtocolMatcher({ matchQuery: "always" });
    expect(
      gqlAlways.buildSignature({
        method: "POST",
        url: "/graphql",
        body: { extensions: { persistedQuery: { sha256Hash: "hash123" } } }
      })
    ).toContain("hash123");
    expect(gqlAlways.normalize({ method: "GET", url: "/graphql?query=%7Ba%7D" }).url).toBe(
      "/graphql"
    );

    // 3. JSON-RPC non-RPC fallback in buildSignature/explainDiff & notification-vs-request both directions
    const rpcMatcher = createJsonRpcProtocolMatcher();
    expect(rpcMatcher.buildSignature({ method: "GET", url: "/not-rpc" })).toBe(
      "JSONRPC::GET::/not-rpc::null"
    );
    const notifCandidate: FixtureEntry = {
      signature: "JSONRPC::POST::/rpc::notify::null",
      protocol: "json-rpc",
      recordedAt: "2026-01-01T00:00:00Z",
      request: {
        method: "POST",
        url: "/rpc",
        headers: {},
        body: { jsonrpc: "2.0", method: "notify" }
      },
      response: { status: 204, headers: {}, body: null }
    };
    expect(rpcMatcher.explainDiff({ method: "GET", url: "/not-rpc" }, notifCandidate)).toContain(
      "incoming request is not a valid JSON-RPC payload"
    );
    expect(
      rpcMatcher.explainDiff(
        { method: "POST", url: "/rpc", body: { jsonrpc: "2.0", method: "notify", id: 9 } },
        notifCandidate
      )
    ).toContain("notification mismatch (recorded notification vs received request with id)");

    // 4. Registry: custom fn matcher buildSignature fallback, custom object matcher returning {} & getMetadata,
    //    and explainMiss with empty URLs / omitted method / omitted context.sessionId
    const customReg = createProtocolRegistry({
      protocols: {
        custom: [
          {
            name: "meta-proto",
            detect: () => ({}) as unknown as boolean,
            buildSignature: () => "META::1",
            getMetadata: () => ({ tag: "custom-v1" }),
            explainDiff: () => ["custom diff reason"]
          }
        ]
      }
    });
    expect(customReg.getMetadata({ url: "/anything" })).toEqual({
      protocol: "meta-proto",
      tag: "custom-v1"
    });
    expect(
      customReg.explainMiss({ url: "/anything" }, [
        {
          signature: "META::OTHER",
          protocol: "meta-proto",
          recordedAt: "2026-01-01T00:00:00Z",
          request: { method: "GET", url: "/anything", headers: {}, body: null },
          response: { status: 200, headers: {}, body: null }
        }
      ]).closestMatches[0].reasons
    ).toEqual(["custom diff reason"]);
    const fnMatcherReg = createProtocolRegistry({
      protocols: {
        custom: [(req) => (req.url === "/fn" ? "FN::OK" : "")]
      }
    });
    const fnProtoMatcher = fnMatcherReg.detect({ url: "/fn" }).matcher;
    expect(fnProtoMatcher.buildSignature({ url: "/other" })).toBe("");
    expect(fnProtoMatcher.buildSignature({ url: "/fn" }, undefined, { matched: true })).toBe(
      "FN::OK"
    );
    expect(fnProtoMatcher.formatLabel({ method: "POST", url: "" })).toBe("Custom: POST /");
    expect(fnProtoMatcher.formatLabel({ url: "/fn" })).toBe("Custom: GET /fn");

    const defaultSessionMiss = reg2.explainMiss({ method: "GET", url: "/private" }, [
      sessCandidate
    ]);
    expect(defaultSessionMiss.closestMatches[0].reasons[0]).toContain(
      'active session is "default"'
    );

    const emptyUrlCandidates: FixtureEntry[] = [
      {
        signature: "GET::/empty-cand::null",
        recordedAt: "2026-01-01T00:00:00Z",
        request: { method: "", url: "", headers: {}, body: null },
        response: { status: 200, headers: {}, body: null }
      }
    ];
    const emptyUrlMiss = unparseableReg.explainMiss({ url: "" }, emptyUrlCandidates);
    expect(emptyUrlMiss.protocol).toBe("raw-url");
  });
});
