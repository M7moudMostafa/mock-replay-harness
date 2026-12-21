import { describe, expect, it, vi } from "vitest";
import {
  MockReplayConfigError,
  MockReplayFixtureError,
  MockReplayMissError,
  MockReplaySequenceExhaustedError,
  REDACTED_PLACEHOLDER,
  cloneDeep,
  createLogger,
  createRequestMatcher,
  createSanitizer,
  formatRequestLabel,
  formatStartupBanner,
  isFixtureEntry,
  isFixtureFileSchema,
  isPlainObject,
  isRealtimeSessionRecord,
  normalizeConfig,
  normalizeHeaders,
  normalizeLoggingConfig,
  normalizeMatchingConfig,
  normalizeProtocolsConfig,
  normalizeRealtimeConfig,
  normalizeRequest,
  normalizeSanitizationConfig,
  normalizeSequencingConfig,
  normalizeStatefulConfig,
  normalizeUrl,
  parseJsonPath,
  parseStructuredBody,
  resolveMode,
  shouldInterceptUrl,
  type FixtureEntry,
  type HeadersInput,
  type LogLevel,
  type MockReplayMode,
  type RealtimeSessionRecord
} from "../src/core/index.js";
import {
  normalizeRequestHeaders,
  parseBodyForMatching,
  sortKeysDeep
} from "../src/core/normalize.js";
import { compileRegexPatterns } from "../src/core/shared.js";

describe("Core Types, Type Guards, and Error Classes", () => {
  it("validates fixtures, schemas, and real-time sessions via type guards", () => {
    expect(isFixtureEntry(null)).toBe(false);
    expect(isFixtureEntry([])).toBe(false);
    expect(isFixtureEntry({ signature: "a", request: null, response: {} })).toBe(false);
    expect(isFixtureEntry({ signature: "a", request: [], response: {} })).toBe(false);
    expect(isFixtureEntry({ signature: "a", request: {}, response: [] })).toBe(false);
    expect(
      isFixtureEntry({
        signature: "GET::/a::null",
        recordedAt: "2026-01-01T00:00:00Z",
        request: { method: "GET", url: "/a", headers: {}, body: null },
        response: { status: 200, headers: {}, body: null }
      })
    ).toBe(true);

    expect(isFixtureFileSchema(null)).toBe(false);
    expect(isFixtureFileSchema([])).toBe(false);
    expect(isFixtureFileSchema({ schemaVersion: "1", fixtures: [] })).toBe(false);
    expect(isFixtureFileSchema({ schemaVersion: 1, updatedAt: "", fixtures: [] })).toBe(true);

    expect(isRealtimeSessionRecord(null)).toBe(false);
    expect(isRealtimeSessionRecord([])).toBe(false);
    expect(
      isRealtimeSessionRecord({ signature: "WS::/x", kind: "other", url: "/x", events: [] })
    ).toBe(false);
    expect(
      isRealtimeSessionRecord({ signature: "WS::/x", kind: "websocket", url: "/x", events: [] })
    ).toBe(true);
    expect(
      isRealtimeSessionRecord({ signature: "SSE::/x", kind: "sse", url: "/x", events: [] })
    ).toBe(true);
  });

  it("constructs rich error instances with diagnostics, causes, and metadata", () => {
    const missEmpty = new MockReplayMissError("sig", "GET", "/empty", {
      diagnostics: { protocol: "rest", label: "", signature: "sig", closestMatches: [], hint: "" }
    });
    expect(missEmpty.name).toBe("MockReplayMissError");
    expect(missEmpty.message).not.toContain("Closest recorded fixtures");

    const missWithFallbackCandidate = new MockReplayMissError("sig", "POST", "/rpc", {
      sessionId: "s1",
      occurrence: 2,
      reason: "custom reason",
      protocol: "json-rpc",
      diagnostics: {
        protocol: "json-rpc",
        label: "JSON-RPC: foo",
        signature: "sig",
        closestMatches: [{ signature: "sig2", protocol: "json-rpc", label: "", reasons: [] }],
        hint: "ignored when closestMatches present"
      }
    });
    expect(missWithFallbackCandidate.sessionId).toBe("s1");
    expect(missWithFallbackCandidate.occurrence).toBe(2);
    expect(missWithFallbackCandidate.reason).toBe("custom reason");
    expect(missWithFallbackCandidate.protocol).toBe("json-rpc");
    expect(missWithFallbackCandidate.message).toContain("different request payload");
    expect(missWithFallbackCandidate.message).toContain("sig2");

    const seqErrDefault = new MockReplaySequenceExhaustedError("sig", "GET", "/poll");
    expect(seqErrDefault.total).toBe(0);
    expect(seqErrDefault.occurrence).toBe(1);

    const seqErrCustom = new MockReplaySequenceExhaustedError("sig", "GET", "/poll", {
      total: 3,
      occurrence: 4,
      reason: "exhausted custom"
    });
    expect(seqErrCustom.total).toBe(3);
    expect(seqErrCustom.reason).toBe("exhausted custom");

    const cfgErrNoField = new MockReplayConfigError("bad");
    expect(cfgErrNoField.field).toBeUndefined();
    const cfgErrField = new MockReplayConfigError("bad", "mode");
    expect(cfgErrField.field).toBe("mode");

    const cause = new SyntaxError("unexpected");
    const fixErr = new MockReplayFixtureError("corrupted", { filePath: "/tmp/a.json", cause });
    expect(fixErr.filePath).toBe("/tmp/a.json");
    expect(fixErr.cause).toBe(cause);
    const fixErrBare = new MockReplayFixtureError("bare");
    expect(fixErrBare.filePath).toBeUndefined();
  });
});

describe("Shared Utilities (shared.ts)", () => {
  it("handles cloneDeep with arrays, nested objects, primitives, and circular references", () => {
    expect(cloneDeep(null)).toBeNull();
    expect(cloneDeep(42)).toBe(42);
    const arr: unknown[] = [1, { a: 2 }];
    arr.push(arr);
    const cloned = cloneDeep(arr);
    expect(cloned[0]).toBe(1);
    expect(cloned[1]).toEqual({ a: 2 });
    expect(cloned[2]).toBe("[Circular]");
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(null)).toBe(false);
  });

  it("normalizes headers with undefined values, string arrays, invalid tuples, and empty input", () => {
    expect(normalizeHeaders(undefined)).toEqual({});
    expect(normalizeHeaders(null)).toEqual({});
    expect(
      normalizeHeaders({
        "X-Multi": ["a", "b"],
        "X-Skip": undefined,
        "X-Num": 42
      })
    ).toEqual({ "x-multi": "a, b", "x-num": "42" });
    expect(normalizeHeaders([["X-Ok", "1"], ["incomplete"]] as unknown as HeadersInput)).toEqual({
      "x-ok": "1"
    });
  });

  it("parses complex JSONPath expressions including root, quotes, unclosed brackets, wildcards, and bare bracket keys", () => {
    expect(parseJsonPath("$")).toEqual([]);
    expect(parseJsonPath("$.a['b.c'][\"d\"][0][*][][bare].*.$..z")).toEqual([
      { type: "key", value: "a" },
      { type: "key", value: "b.c" },
      { type: "key", value: "d" },
      { type: "index", value: 0 },
      { type: "wildcard" },
      { type: "wildcard" },
      { type: "key", value: "bare" },
      { type: "wildcard" },
      { type: "key", value: "$" },
      { type: "descend" },
      { type: "key", value: "z" }
    ]);
    expect(parseJsonPath("$.a[unclosed")).toEqual([{ type: "key", value: "a" }]);
  });

  it("parses structured Fetch/XHR bodies across JSON, plain text, URLSearchParams, empty, and objects", () => {
    expect(parseStructuredBody(undefined)).toBeNull();
    expect(parseStructuredBody(null)).toBeNull();
    expect(parseStructuredBody("")).toBeNull();
    expect(parseStructuredBody('{"a":1}')).toEqual({ a: 1 });
    expect(parseStructuredBody("plain text")).toBe("plain text");
    expect(parseStructuredBody(new URLSearchParams({ a: "1", b: "2" }))).toBe("a=1&b=2");
    const obj = { custom: true };
    expect(parseStructuredBody(obj)).toBe(obj);
  });
});

describe("Logger & Formatting (logger.ts)", () => {
  it("formats request labels across all protocols and fallback values", () => {
    expect(formatRequestLabel()).toBe("GET /");
    expect(formatRequestLabel({ label: "Custom Label" })).toBe("Custom Label");
    expect(formatRequestLabel({ protocol: "json-rpc", url: "/rpc" })).toBe("JSON-RPC: /rpc");
    expect(formatRequestLabel({ protocol: "json-rpc", rpcMethod: "ping" })).toBe("JSON-RPC: ping");
    expect(formatRequestLabel({ protocol: "graphql", url: "/gql" })).toBe("GraphQL: /gql");
    expect(formatRequestLabel({ protocol: "graphql", operationName: "GetUser" })).toBe(
      "GraphQL: GetUser"
    );
    expect(formatRequestLabel({ protocol: "websocket", url: "ws://x/chat" })).toBe(
      "WS ws://x/chat"
    );
    expect(formatRequestLabel({ protocol: "sse", url: "/events" })).toBe("SSE /events");
  });

  it("formats startup banner with singular/plural fixture and realtime counts", () => {
    const emptyBanner = formatStartupBanner();
    expect(emptyBanner).toContain("Mode: REPLAY");
    expect(emptyBanner).toContain("Fixtures: ./fixtures");

    const singular = formatStartupBanner({
      mode: "record",
      fixtureFile: "custom.json",
      fixtureCount: 1,
      realtimeCount: 1
    });
    expect(singular).toContain("1 HTTP fixture, 1 real-time session");

    const plural = formatStartupBanner({
      fixtureCount: 2,
      realtimeCount: 3
    });
    expect(plural).toContain("2 HTTP fixtures, 3 real-time sessions");

    const zeroCounts = formatStartupBanner({ realtimeCount: 0 });
    expect(zeroCounts).not.toContain("Loaded:");
  });

  it("routes all log levels through custom and default console writers", () => {
    const entries: Array<[LogLevel, string]> = [];
    const logger = createLogger({
      enabled: true,
      level: "debug",
      writer: (lvl, msg) => entries.push([lvl, msg])
    });

    logger.banner({ mode: "auto" });
    logger.replay({ method: "GET", url: "/a" });
    logger.record({ method: "POST", url: "/b" });
    logger.passthrough("GET /pass");
    logger.passthrough({ method: "GET", url: "/pass2" });
    logger.miss("GET /miss");
    logger.miss({ method: "GET", url: "/miss2" }, "not found");
    logger.warn("warn msg");
    logger.error("error msg");
    logger.debug("debug msg");

    expect(entries.some(([l, m]) => l === "info" && m.includes("All systems ready."))).toBe(true);
    expect(entries.some(([l, m]) => l === "debug" && m === "[PASSTHROUGH] GET /pass")).toBe(true);
    expect(entries.some(([l, m]) => l === "warn" && m.includes("not found"))).toBe(true);
    expect(entries.some(([l, m]) => l === "warn" && m.includes("warn msg"))).toBe(true);
    expect(entries.some(([l, m]) => l === "error" && m.includes("error msg"))).toBe(true);
    expect(entries.some(([l, m]) => l === "debug" && m.includes("debug msg"))).toBe(true);

    // Default console writer
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const consoleLogger = createLogger({ enabled: true, level: "debug" });
    consoleLogger.replay("GET /x");
    consoleLogger.warn("w");
    consoleLogger.error("e");
    expect(logSpy).toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();
    expect(errSpy).toHaveBeenCalled();

    // Silent level drops everything even when enabled
    const silentEntries: string[] = [];
    const silentLevelLogger = createLogger({
      enabled: true,
      level: "silent",
      writer: (_l, m) => silentEntries.push(m)
    });
    silentLevelLogger.error("dropped");
    expect(silentEntries).toHaveLength(0);

    // Unknown level falls back to info priority
    const unknownLevelLogger = createLogger({
      enabled: true,
      level: "unknown" as LogLevel,
      writer: (_l, m) => silentEntries.push(m)
    });
    unknownLevelLogger.replay("GET /ok");
    expect(silentEntries).toEqual(["[REPLAY] GET /ok"]);

    // Default options call
    const defaultLogger = createLogger();
    expect(defaultLogger.enabled).toBe(false);
    expect(defaultLogger.level).toBe("warn");
  });
});

describe("Comprehensive Config Normalization & Validation (config.ts)", () => {
  it("validates resolveMode with explicit env, empty/invalid defaults, and missing process", () => {
    expect(resolveMode(undefined, "replay", {})).toBe("replay");
    expect(resolveMode(undefined, "replay", { MOCK_REPLAY_MODE: "auto" })).toBe("auto");
    expect(resolveMode(null, "strict", {})).toBe("strict");
    expect(() => resolveMode("invalid", "replay", {})).toThrow(MockReplayConfigError);
    expect(() => resolveMode(undefined, "bad" as MockReplayMode, {})).toThrow(
      MockReplayConfigError
    );
    const origProcess = globalThis.process;
    try {
      Object.defineProperty(globalThis, "process", { value: undefined, configurable: true });
      expect(resolveMode(undefined, "auto")).toBe("auto");
    } finally {
      Object.defineProperty(globalThis, "process", { value: origProcess, configurable: true });
    }
  });

  it("validates all normalizeConfig top-level fields and errors", () => {
    expect(() => normalizeConfig(null as unknown as Record<string, unknown>)).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeConfig([] as unknown as Record<string, unknown>)).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeConfig({ include: [123 as unknown as string] })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeConfig({ exclude: "not-arr" as unknown as string[] })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeConfig({ baseUrl: 123 as unknown as string })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeConfig({ fixturesDir: 123 as unknown as string })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeConfig({ fixtureFile: 123 as unknown as string })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeConfig({ onRecord: "nope" as unknown as () => void })).toThrow(
      MockReplayConfigError
    );
    expect(
      normalizeConfig({ include: ["/api", /^\/v2/], exclude: ["/skip"] }).include
    ).toHaveLength(2);
  });

  it("validates matching config shortcuts, patterns, custom matchers, and rules", () => {
    const withLegacy = normalizeMatchingConfig({
      ignoreQueryParams: ["q"],
      ignoreFields: ["f"],
      matchHeaders: ["x-h"],
      matching: { ignorePatterns: [/abc/, { pattern: "def", placeholder: "<D>" }] }
    });
    expect(withLegacy.ignoreQueryParams).toEqual(["q"]);
    expect(withLegacy.ignoreBodyFields).toEqual(["f"]);
    expect(withLegacy.matchHeaders).toEqual(["x-h"]);

    const withIgnoreFieldsNested = normalizeMatchingConfig({
      matching: { ignoreFields: ["nestedF"], rules: [() => "SIG"], customMatchers: [() => "SIG"] }
    });
    expect(withIgnoreFieldsNested.ignoreBodyFields).toEqual(["nestedF"]);

    expect(() =>
      normalizeMatchingConfig({ matching: "bad" as unknown as Record<string, unknown> })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({ matching: { exact: "yes" as unknown as boolean } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({ matching: { ignorePatterns: "bad" as unknown as RegExp[] } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({
        matching: { ignorePatterns: [{ pattern: "a", placeholder: 1 as unknown as string }] }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({
        matching: { ignorePatterns: [42 as unknown as RegExp] }
      })
    ).toThrow(MockReplayConfigError);

    // Custom matcher validations
    expect(() =>
      normalizeMatchingConfig({ matching: { customMatchers: "bad" as unknown as [] } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({ matching: { customMatchers: [null as unknown as () => false] } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({
        matching: { customMatchers: [{ name: "" }] }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({
        matching: {
          customMatchers: [{ name: "ok", detect: () => true }]
        }
      })
    ).toThrow(MockReplayConfigError);

    // Matching rule validations
    expect(() => normalizeMatchingConfig({ matching: { rules: "bad" as unknown as [] } })).toThrow(
      MockReplayConfigError
    );
    expect(() =>
      normalizeMatchingConfig({ matching: { rules: [123 as unknown as () => void] } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({
        matching: { rules: [{ match: "no" as unknown as () => boolean, signature: () => "x" }] }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({
        matching: {
          rules: [{ transform: "no" as unknown as (r: { url: string }) => { url: string } }]
        }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeMatchingConfig({
        matching: { rules: [{ signature: "no" as unknown as () => string }] }
      })
    ).toThrow(MockReplayConfigError);
    expect(() => normalizeMatchingConfig({ matching: { rules: [{}] } })).toThrow(
      MockReplayConfigError
    );
  });

  it("validates protocols config variants and invalid values", () => {
    const p1 = normalizeProtocolsConfig({
      protocols: {
        rest: false,
        jsonrpc: { matchId: true, endpoints: ["/rpc"] },
        graphQL: { enabled: true, endpoints: ["/gql"] }
      }
    });
    expect(p1.rest.enabled).toBe(false);
    expect(p1.jsonRpc.ignoreId).toBe(false);
    expect(p1.jsonRpc.endpoints).toEqual(["/rpc"]);
    expect(p1.graphql.endpoints).toEqual(["/gql"]);

    const p2 = normalizeProtocolsConfig({
      protocols: { rest: { enabled: true }, jsonRpc: {}, graphql: {} }
    });
    expect(p2.rest.enabled).toBe(true);
    expect(p2.jsonRpc.ignoreId).toBe(true);

    const p3 = normalizeProtocolsConfig({ protocols: { rest: {} } });
    expect(p3.rest.enabled).toBe(true);

    expect(() =>
      normalizeProtocolsConfig({ protocols: { rest: 1 as unknown as boolean } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeProtocolsConfig({ protocols: { jsonRpc: 1 as unknown as boolean } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeProtocolsConfig({ protocols: { graphql: 1 as unknown as boolean } })
    ).toThrow(MockReplayConfigError);
  });

  it("validates realtime, logging, sequencing, stateful, and sanitization configs", () => {
    // Realtime variants
    expect(normalizeRealtimeConfig({ realtime: false }).enabled).toBe(false);
    expect(normalizeRealtimeConfig({ realtime: { speed: 0 } }).timing).toBe("instant");
    expect(normalizeRealtimeConfig({ realtime: { speed: Infinity } }).speed).toBe(Infinity);
    expect(normalizeRealtimeConfig({ realtime: { timing: "instant" } }).speed).toBe(Infinity);
    expect(normalizeRealtimeConfig({ realtime: { timing: "accelerated" } }).speed).toBe(2);
    expect(normalizeRealtimeConfig({ realtime: { speed: 4 } }).timing).toBe("accelerated");
    expect(
      normalizeRealtimeConfig({
        realtime: {
          webSocket: {
            enabled: true,
            include: ["/ws"],
            exclude: ["/hmr"],
            excludeProtocols: ["vite-hmr"]
          },
          sse: { enabled: true, include: ["/sse"], exclude: ["/skip"], recordReconnects: false }
        }
      }).websocket.excludeProtocols
    ).toEqual(["vite-hmr"]);
    expect(
      normalizeRealtimeConfig({ realtime: { websocket: false, sse: false } }).sse.enabled
    ).toBe(false);
    expect(normalizeRealtimeConfig({ realtime: { websocket: {}, sse: {} } }).sse.enabled).toBe(
      true
    );

    expect(() => normalizeRealtimeConfig({ realtime: { timing: "bad" as "instant" } })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeRealtimeConfig({ realtime: { speed: -2 } })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeRealtimeConfig({ realtime: { maxDelayMs: -1 } })).toThrow(
      MockReplayConfigError
    );
    expect(() =>
      normalizeRealtimeConfig({ realtime: { websocket: "bad" as unknown as boolean } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeRealtimeConfig({ realtime: { sse: "bad" as unknown as boolean } })
    ).toThrow(MockReplayConfigError);

    // Logging variants
    expect(normalizeLoggingConfig({ logging: true }).enabled).toBe(true);
    expect(normalizeLoggingConfig({ verbose: true }).level).toBe("debug");
    expect(normalizeLoggingConfig({ silent: true, logging: true }).enabled).toBe(false);
    expect(() => normalizeLoggingConfig({ logging: { level: "nope" as LogLevel } })).toThrow(
      MockReplayConfigError
    );

    // Sequencing variants
    expect(() =>
      normalizeSequencingConfig({
        sequencing: { fallbackResponse: "invalid" as unknown as null }
      })
    ).toThrow(MockReplayConfigError);

    // Stateful variants
    expect(
      normalizeStatefulConfig({
        stateful: { sessionHeader: "X-Sess", scenarioHeader: "X-Scen" }
      })
    ).toMatchObject({ sessionHeader: "x-sess", scenarioHeader: "x-scen" });
    expect(() => normalizeStatefulConfig({ stateful: { defaultSessionId: "  " } })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeStatefulConfig({ stateful: { sessionHeader: "  " } })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeStatefulConfig({ stateful: { scenario: "  " } })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeStatefulConfig({ stateful: { scenarioHeader: "  " } })).toThrow(
      MockReplayConfigError
    );

    // Sanitization variants
    const withRedactKeys = normalizeSanitizationConfig({ redactKeys: ["customKey"] });
    expect(withRedactKeys.replaceDefaults).toBe(true);
    expect(withRedactKeys.fields).toEqual(["customKey"]);
    expect(withRedactKeys.headers).toEqual(["customKey"]);
  });
});

describe("Normalization, Matcher & Sanitizer Edge Cases", () => {
  it("covers normalize.ts edge cases (JSONPath wildcards/indices/missing keys, invalid JSON body, exact cross-origin URL, invalid URL filter)", () => {
    expect(sortKeysDeep([3, { b: 1, a: 2 }])).toEqual([3, { a: 2, b: 1 }]);
    expect(parseBodyForMatching("{invalid json")).toBe("{invalid json");
    expect(parseBodyForMatching("plain")).toBe("plain");
    expect(parseBodyForMatching("")).toBeNull();

    // JSONPath stripping edge cases
    const body = {
      arr: [{ k: 1 }, { k: 2 }],
      wildObj: { x: 1, y: 2 },
      nestedWild: { a: { drop: 1, keep: 2 } },
      nestedIdx: [10, 20, 30],
      missingRoot: 5
    };
    const stripped = normalizeRequest(
      { method: "POST", url: "/x", body },
      {
        matching: {
          ignorePaths: [
            "$..",
            "$.arr[*]",
            "$.wildObj.*",
            "$.nestedWild.*.drop",
            "$.nestedIdx[1]",
            "$.nestedIdx[99]",
            "$.nestedIdx.notAnIndex",
            "$.doesNotExist.child",
            "$.missingRoot.sub",
            "$.arr[0]"
          ]
        }
      }
    );
    expect(stripped.body).toEqual({
      arr: [],
      missingRoot: 5,
      nestedIdx: [10, 30],
      nestedWild: { a: { keep: 2 } },
      wildObj: {}
    });

    // Object wildcard index on plain object (index token against non-array -> unchanged)
    const idxOnObj = normalizeRequest(
      { method: "POST", url: "/x", body: { obj: { a: 1 } } },
      { matching: { ignorePaths: ["$.obj[0]"] } }
    );
    expect(idxOnObj.body).toEqual({ obj: { a: 1 } });

    // Exact mode with cross-origin absolute URL + exact headers + pattern in pathname
    expect(
      normalizeUrl("https://other.example.com/v1/items?b=2&a=1", {
        exact: true,
        baseUrl: "http://localhost:3000"
      })
    ).toBe("https://other.example.com/v1/items?b=2&a=1");

    expect(
      normalizeUrl("/items/tok_123?k=1&k=2", {
        ignorePatterns: [/tok_\d+/]
      })
    ).toBe("/items/<IGNORED>?k=1&k=2");

    expect(normalizeRequestHeaders({ "X-A": "1" }, { exact: true })).toEqual({ "x-a": "1" });

    // Unparseable URL fallback in shouldInterceptUrl
    expect(shouldInterceptUrl("http://[::1", ["[::1"], [])).toBe(true);
    expect(shouldInterceptUrl("/a", undefined, undefined)).toBe(true);

    // Matcher convenience methods & matchHeaders: "all"
    const matcher = createRequestMatcher({ matching: { matchHeaders: "all" } });
    expect(matcher.config.matchHeaders).toBe("all");
    expect(matcher.normalizeUrl("/a?b=2&a=1")).toBe("/a?a=1&b=2");
    expect(matcher.normalizeRequest({ method: "GET", url: "/a" }).method).toBe("GET");
  });

  it("covers sanitizer edge cases (disabled mode, JSONPath tokens, invalid URLs, circular refs, non-objects, realtime sessions)", () => {
    const disabled = createSanitizer({ enabled: false });
    expect(disabled.sanitizeString("Bearer secret")).toBe("Bearer secret");
    expect(disabled.sanitizeHeaders({ Authorization: "Bearer secret" })).toEqual({
      authorization: "Bearer secret"
    });
    expect(disabled.sanitizeBody({ password: "123" })).toEqual({ password: "123" });
    expect(disabled.sanitizeUrl("https://a.com?token=123")).toBe("https://a.com?token=123");

    // Pre-normalized config fast-path + built-in patterns disabled + replaceDefaults
    const customSan = createSanitizer({
      ...normalizeSanitizationConfig({
        sanitization: {
          replaceDefaults: true,
          fields: ["secret"],
          headers: ["x-sec"],
          detectBuiltInPatterns: false,
          paths: [
            "$..",
            "$..deepKey",
            "$.items[*]",
            "$.nums[0]",
            "$.nums[99]",
            "$.nums.nonIndex",
            "$.map.*",
            "$.nestedMap.*.inner",
            "$.nestedArr[0].v",
            "$.missing.key",
            "$.prim.key",
            "$.obj[0]"
          ]
        }
      }),
      __normalizedSanitization: true
    });

    expect(customSan.sanitizeString("Bearer keep-me")).toBe("Bearer keep-me");
    const redacted = customSan.sanitizeBody({
      deep: [{ deepKey: "v1" }, { other: { deepKey: "v2" } }],
      items: ["a", "b"],
      nums: [1, 2],
      map: { k1: "a", k2: "b" },
      nestedMap: { x: { inner: "secret" } },
      nestedArr: [{ v: "x" }, { v: "y" }],
      prim: 42,
      obj: { a: 1 }
    });
    expect(redacted.deep).toEqual([
      { deepKey: REDACTED_PLACEHOLDER },
      { other: { deepKey: REDACTED_PLACEHOLDER } }
    ]);
    expect(redacted.items).toEqual([REDACTED_PLACEHOLDER, REDACTED_PLACEHOLDER]);
    expect(redacted.nums).toEqual([REDACTED_PLACEHOLDER, 2]);
    expect(redacted.map).toEqual({ k1: REDACTED_PLACEHOLDER, k2: REDACTED_PLACEHOLDER });
    expect(redacted.nestedMap).toEqual({ x: { inner: REDACTED_PLACEHOLDER } });
    expect(redacted.nestedArr).toEqual([{ v: REDACTED_PLACEHOLDER }, { v: "y" }]);

    // Circular ref, malformed JSON string, invalid URL, relative URL with query/hash, non-object fixture/session
    const defaultSan = createSanitizer({
      patterns: [{ pattern: "SECRET_\\d+", replacement: "<S>" }]
    });
    const circ: { a: number; self?: unknown } = { a: 1 };
    circ.self = circ;
    expect(defaultSan.sanitizeBody(circ)).toEqual({ a: 1, self: "[Circular]" });
    expect(defaultSan.sanitizeBody("{not-valid-json Bearer tok123}")).toBe(
      `{not-valid-json Bearer ${REDACTED_PLACEHOLDER}}`
    );
    expect(defaultSan.sanitizeUrl("http://[::1/SECRET_99")).toBe("http://[::1/<S>");
    expect(defaultSan.sanitizeUrl("/api/x?note=Bearer%20abc#top")).toBe(
      `/api/x?note=Bearer+${encodeURIComponent(REDACTED_PLACEHOLDER)}#top`
    );
    expect(defaultSan.sanitizeUrl("/api/clean?page=1")).toBe("/api/clean?page=1");
    expect(defaultSan.sanitizeUrl("/api/x?token=abc")).toContain("/api/x?");
    expect(defaultSan.sanitizeFixture(null as unknown as FixtureEntry)).toBeNull();
    expect(
      defaultSan.sanitizeFixture({ signature: "Bearer abc" } as unknown as FixtureEntry).signature
    ).toBe(`Bearer ${REDACTED_PLACEHOLDER}`);
    expect(defaultSan.sanitizeRealtimeSession(null as unknown as RealtimeSessionRecord)).toBeNull();
    expect(
      defaultSan.sanitizeRealtimeSession({
        id: "1",
        kind: "websocket",
        signature: "WS::/x",
        url: "/x",
        events: [
          { type: "message", dataType: "binary", data: "AQID" },
          { type: "close", reason: "Bearer secret" }
        ]
      }).events
    ).toEqual([
      { type: "message", dataType: "binary", data: "AQID" },
      { type: "close", reason: `Bearer ${REDACTED_PLACEHOLDER}` }
    ]);
    expect(
      defaultSan.sanitizeRealtimeSession({
        id: "2",
        kind: "sse",
        signature: "SSE::/x",
        url: "/x",
        events: undefined as unknown as []
      }).events
    ).toEqual([]);

    // JSON array string sanitization, logger unknown level fallback, parseBodyForMatching & compileRegexPatterns edge cases
    expect(defaultSan.sanitizeBody('[{"token":"secret123"}]')).toBe(
      JSON.stringify([{ token: REDACTED_PLACEHOLDER }])
    );

    const fallbackLogLines: string[] = [];
    const fallbackLogger = createLogger({
      enabled: true,
      level: "nonexistent" as unknown as "info",
      writer: (lvl, msg) => fallbackLogLines.push(`${lvl}:${msg}`)
    });
    fallbackLogger.record("GET /fallback");
    expect(fallbackLogLines).toEqual(["info:[RECORD] GET /fallback"]);

    // createLogger({ enabled: true }) with default level ("info")
    const defaultEnabledLogger = createLogger({ enabled: true });
    expect(defaultEnabledLogger.level).toBe("info");

    expect(parseBodyForMatching("[1, 2, 3]")).toEqual([1, 2, 3]);
    expect(parseBodyForMatching("{malformed json}")).toBe("{malformed json}");

    const compiled = compileRegexPatterns(
      [
        /foo/g,
        /bar/i,
        { pattern: /baz/g, replacement: "Z" },
        { pattern: /qux/i },
        { pattern: "quux" }
      ],
      "<DEF>",
      "replacement"
    );
    expect(compiled.map((c) => [c.regex.flags, c.value])).toEqual([
      ["g", "<DEF>"],
      ["gi", "<DEF>"],
      ["g", "Z"],
      ["gi", "<DEF>"],
      ["g", "<DEF>"]
    ]);
  });
});
