// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockReplayConfigError,
  MockReplayEngine,
  MockReplayFixtureError,
  MockReplayMissError,
  MockReplaySequenceExhaustedError,
  MockReplayStrictError,
  buildMissStrictViolation,
  installHarness,
  normalizeConfig,
  normalizeStrictConfig,
  validateFixtureResponse,
  type FixtureEntry,
  type StrictViolation
} from "../src/browser/index.js";

const origFetch = window.fetch;
const origXHR = window.XMLHttpRequest;
const origWS = window.WebSocket;
const origES = window.EventSource;

afterEach(() => {
  window.fetch = origFetch;
  window.XMLHttpRequest = origXHR;
  window.WebSocket = origWS;
  window.EventSource = origES;
  vi.restoreAllMocks();
});

function makeFixture(
  method: string,
  url: string,
  body: unknown = { ok: true },
  extra: Partial<FixtureEntry> = {}
): FixtureEntry {
  return {
    signature: `${method}::${url}::null`,
    recordedAt: "2026-12-23T00:00:00.000Z",
    sequenceIndex: 0,
    request: { method, url, headers: {}, body: null },
    response: { status: 200, statusText: "OK", headers: {}, body },
    ...extra
  };
}

describe("Strict Mode Configuration, Error Codes & Core Engine", () => {
  it("exposes stable error codes on all custom error classes and formats single/multi MockReplayStrictError messages", () => {
    expect(new MockReplayConfigError("bad").code).toBe("MOCK_REPLAY_CONFIG_ERROR");
    expect(new MockReplayMissError("sig", "GET", "/a").code).toBe("MOCK_REPLAY_MISS");
    expect(new MockReplaySequenceExhaustedError("sig", "GET", "/a").code).toBe(
      "MOCK_REPLAY_SEQUENCE_EXHAUSTED"
    );
    expect(new MockReplayFixtureError("bad").code).toBe("MOCK_REPLAY_FIXTURE_ERROR");

    const single = new MockReplayStrictError({
      kind: "response-mismatch",
      message: "Status mismatch",
      method: "GET",
      url: "/api/orders",
      protocol: "rest",
      signature: "GET::/api/orders::null",
      sessionId: "s1",
      scenario: "default",
      expected: { status: 200 },
      actual: { status: 500 },
      hint: "Re-record fixture",
      timestamp: "2026-12-23T00:00:00.000Z"
    });
    expect(single).toBeInstanceOf(MockReplayStrictError);
    expect(single.code).toBe("MOCK_REPLAY_STRICT_ERROR");
    expect(single.kind).toBe("response-mismatch");
    expect(single.method).toBe("GET");
    expect(single.url).toBe("/api/orders");
    expect(single.protocol).toBe("rest");
    expect(single.sessionId).toBe("s1");
    expect(single.scenario).toBe("default");
    expect(single.expected).toEqual({ status: 200 });
    expect(single.actual).toEqual({ status: 500 });
    expect(single.message).toContain("Expected:");
    expect(single.message).toContain("Actual:");
    expect(single.message).toContain("How to fix:");

    const minimalSingle = new MockReplayStrictError({
      kind: "missing-fixture",
      message: "Missing",
      expected: "200",
      actual: "404",
      timestamp: "2026-12-23T00:00:00.000Z"
    });
    expect(minimalSingle.message).toContain("Expected: 200");
    expect(minimalSingle.message).toContain("Actual: 404");

    const emptyArrErr = new MockReplayStrictError([]);
    expect(emptyArrErr.kind).toBe("unexpected-request");
    expect(emptyArrErr.violations).toHaveLength(1);

    const multi = new MockReplayStrictError([
      {
        kind: "missing-fixture",
        message: "Missing /a",
        hint: "Record /a",
        timestamp: "2026-12-23T00:00:00.000Z"
      },
      {
        kind: "unused-fixture",
        message: "Unused /b",
        timestamp: "2026-12-23T00:00:00.000Z"
      }
    ]);
    expect(multi.violations).toHaveLength(2);
    expect(multi.message).toContain("failed with 2 violation(s)");
    expect(multi.message).toContain("1. [missing-fixture] Missing /a (Record /a)");
    expect(multi.message).toContain("2. [unused-fixture] Unused /b");
  });

  it("normalizes and validates strict mode configuration options eagerly", () => {
    expect(normalizeStrictConfig().enabled).toBe(false);
    expect(normalizeStrictConfig({}, "strict").enabled).toBe(true);
    expect(normalizeStrictConfig({ strict: true }).enabled).toBe(true);
    expect(normalizeStrictConfig({ strict: false }, "strict").enabled).toBe(false);
    expect(normalizeStrictConfig({ strict: { blockPassthrough: true } })).toMatchObject({
      enabled: true,
      blockPassthrough: true,
      failOnMissing: true,
      failOnSequenceExhausted: true,
      failOnRealtimeMiss: true,
      validateResponses: true,
      throwOnRealtimeMiss: true
    });

    const autoStrict = normalizeConfig({ strict: true });
    expect(autoStrict.mode).toBe("strict");
    expect(autoStrict.sequencing.onExhausted).toBe("error");

    const strictObjDefaultMode = normalizeConfig({ strict: { failOnUnusedFixtures: true } });
    expect(strictObjDefaultMode.mode).toBe("strict");

    const strictObjDisabled = normalizeConfig({ strict: { enabled: false } });
    expect(strictObjDisabled.mode).toBe("replay");

    const explicitExhaustion = normalizeConfig({
      mode: "strict",
      sequencing: { onExhausted: "cycle" }
    });
    expect(explicitExhaustion.sequencing.onExhausted).toBe("cycle");

    expect(() => normalizeStrictConfig({ strict: "invalid" as unknown as boolean })).toThrow(
      MockReplayConfigError
    );
    expect(() =>
      normalizeStrictConfig({ strict: { enabled: "yes" as unknown as boolean } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      normalizeStrictConfig({ strict: { validateMatch: "fn" as unknown as () => boolean } })
    ).toThrow(MockReplayConfigError);
    expect(() => normalizeConfig({ onStrictViolation: 123 as unknown as () => void })).toThrow(
      MockReplayConfigError
    );
  });

  it("validates fixture response integrity and custom validateMatch rules in strict mode", () => {
    const strictCfg = normalizeStrictConfig({ strict: true });
    const req = { url: "/api/items" };

    expect(
      validateFixtureResponse(
        req,
        {
          signature: "GET::/api/items::null",
          recordedAt: "",
          request: { method: "GET", url: "/api/items", headers: {}, body: null },
          response: null as unknown as FixtureEntry["response"]
        },
        strictCfg
      )?.kind
    ).toBe("response-mismatch");

    expect(
      validateFixtureResponse(
        req,
        makeFixture("GET", "/api/items", {}, { response: { status: 999, headers: {}, body: {} } }),
        strictCfg
      )?.kind
    ).toBe("response-mismatch");

    expect(
      validateFixtureResponse(
        req,
        makeFixture("GET", "/api/items", "{broken", {
          response: {
            status: 200,
            headers: { "content-type": "application/json" },
            body: "{broken"
          }
        }),
        strictCfg
      )?.kind
    ).toBe("response-mismatch");

    expect(
      validateFixtureResponse(
        req,
        makeFixture("GET", "/api/items", '{"ok":true}', {
          response: {
            status: 200,
            headers: {},
            contentType: "application/vnd.api+json",
            body: '{"ok":true}'
          }
        }),
        strictCfg
      )
    ).toBeNull();

    // Non-object headers fallback & custom validateMatch return variants (false, string, { valid: false }, { valid: false, reason }, true)
    const entryWithBadHeaders = makeFixture("GET", "/api/items", "ok", {
      response: { status: 200, headers: null as unknown as Record<string, string>, body: "ok" }
    });
    expect(validateFixtureResponse(req, entryWithBadHeaders, strictCfg)).toBeNull();

    const falseCheck = normalizeStrictConfig({
      strict: { validateResponses: false, validateMatch: () => false }
    });
    expect(validateFixtureResponse(req, entryWithBadHeaders, falseCheck)?.kind).toBe(
      "response-mismatch"
    );

    const strCheck = normalizeStrictConfig({
      strict: { validateMatch: () => "missing required field id" }
    });
    expect(validateFixtureResponse(req, entryWithBadHeaders, strCheck)?.message).toContain(
      "missing required field id"
    );

    const objWithReason = normalizeStrictConfig({
      strict: {
        validateMatch: () => ({ valid: false, reason: "wrong status", expected: 201, actual: 200 })
      }
    });
    const vReason = validateFixtureResponse(req, entryWithBadHeaders, objWithReason);
    expect(vReason?.message).toBe("wrong status");
    expect(vReason?.expected).toBe(201);

    const objNoReason = normalizeStrictConfig({
      strict: { validateMatch: () => ({ valid: false }) }
    });
    expect(validateFixtureResponse(req, entryWithBadHeaders, objNoReason)?.message).toContain(
      "Strict response mismatch detected"
    );

    const okCheck = normalizeStrictConfig({
      strict: { validateMatch: () => ({ valid: true }) }
    });
    expect(validateFixtureResponse(req, entryWithBadHeaders, okCheck)).toBeNull();
  });

  it("enforces strict mode across Fetch, XHR, WebSocket, and SSE with unused fixture detection and diagnostics", async () => {
    window.WebSocket = class StubWS {} as unknown as typeof WebSocket;
    window.EventSource = class StubES {} as unknown as typeof EventSource;
    const violations: StrictViolation[] = [];
    const fixtures: FixtureEntry[] = [
      makeFixture("GET", "/api/users?role=admin", { users: ["Ada"] }),
      makeFixture("GET", "/api/unused", { stale: true }),
      makeFixture("GET", "/api/bad-json", "{invalid", {
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: "{invalid"
        }
      }),
      makeFixture("GET", "/api/alt-scenario", { alt: true }, { scenario: "alt" })
    ];

    const harness = installHarness({
      mode: "strict",
      include: ["/api", "/ws", "/sse"],
      fixtures,
      strict: {
        blockPassthrough: true,
        failOnUnusedFixtures: true
      },
      onStrictViolation: (v) => violations.push(v)
    });

    try {
      expect(harness.isStrictMode()).toBe(true);

      // 1. Valid Fetch hit
      const okRes = await fetch("/api/users?role=admin");
      expect(await okRes.json()).toEqual({ users: ["Ada"] });

      // 2. Sequence exhaustion fails immediately in strict mode
      await expect(fetch("/api/users?role=admin")).rejects.toThrow(MockReplayStrictError);
      expect(violations.at(-1)?.kind).toBe("sequence-exhausted");

      // 3. Request mismatch (same route, different query param -> closest match exists!)
      await expect(fetch("/api/users?role=guest")).rejects.toThrow(MockReplayStrictError);
      expect(violations.at(-1)?.kind).toBe("request-mismatch");

      // 4. Missing fixture (completely unrecorded endpoint)
      await expect(fetch("/api/completely-unknown")).rejects.toThrow(MockReplayStrictError);
      expect(violations.at(-1)?.kind).toBe("missing-fixture");

      // 5. Response integrity mismatch in Fetch
      await expect(fetch("/api/bad-json")).rejects.toThrow(MockReplayStrictError);
      expect(violations.at(-1)?.kind).toBe("response-mismatch");

      // 6. Blocked passthrough in Fetch
      await expect(fetch("/external/analytics")).rejects.toThrow(MockReplayStrictError);
      expect(violations.at(-1)?.kind).toBe("passthrough-blocked");

      // 7. WebSocket blocked passthrough & realtime miss (throwOnRealtimeMiss: true)
      expect(() => new WebSocket("ws://localhost/other/socket")).toThrow(MockReplayStrictError);
      expect(violations.at(-1)?.kind).toBe("passthrough-blocked");
      expect(() => new WebSocket("ws://localhost/ws/unrecorded")).toThrow(MockReplayStrictError);
      expect(violations.at(-1)?.kind).toBe("realtime-miss");

      // 8. SSE blocked passthrough & realtime miss (throwOnRealtimeMiss: true)
      expect(() => new EventSource("http://localhost/other/stream")).toThrow(MockReplayStrictError);
      expect(violations.at(-1)?.kind).toBe("passthrough-blocked");
      expect(() => new EventSource("http://localhost/sse/unrecorded")).toThrow(
        MockReplayStrictError
      );
      expect(violations.at(-1)?.kind).toBe("realtime-miss");

      // 9. XHR synchronous strict errors (passthrough-blocked, response-mismatch, miss)
      const xhrPass = new XMLHttpRequest();
      xhrPass.open("GET", "/external/xhr", false);
      expect(() => xhrPass.send()).toThrow(MockReplayStrictError);

      const xhrBad = new XMLHttpRequest();
      xhrBad.open("GET", "/api/bad-json", false);
      harness.resetSequence();
      expect(() => xhrBad.send()).toThrow(MockReplayStrictError);

      const xhrMiss = new XMLHttpRequest();
      xhrMiss.open("GET", "/api/xhr-missing", false);
      expect(() => xhrMiss.send()).toThrow(MockReplayStrictError);

      // 10. XHR async strict error records violation and emits error event cleanly
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      await new Promise<void>((resolve) => {
        const xhrAsync = new XMLHttpRequest();
        xhrAsync.open("GET", "/api/xhr-async-miss", true);
        xhrAsync.onerror = () => resolve();
        xhrAsync.send();
      });
      expect(warnSpy).toHaveBeenCalled();

      // 11. Unused fixtures & assertStrict reporting
      expect(harness.getUnusedFixtures().length).toBeGreaterThan(0);
      expect(harness.getUnusedFixtures({ scenario: "alt" })).toHaveLength(1);
      expect(
        harness.getUnusedFixtures({ allScenarios: true }).some((f) => f.scenario === "alt")
      ).toBe(true);
      expect(
        buildMissStrictViolation(
          { url: "/no-method" },
          {
            signature: "GET::/no-method::null",
            protocol: "rest",
            label: "GET /no-method",
            entry: null,
            sessionId: "default",
            scenario: "default",
            sequenceIndex: -1,
            occurrence: 1,
            exhausted: false,
            fallback: false,
            total: 0,
            diagnostics: null
          }
        ).method
      ).toBe("GET");
      harness.setScenario("alt");
      expect(harness.getUnusedFixtures()).toHaveLength(1);
      harness.setScenario("default");
      expect(harness.getUnusedFixtures({ sessionId: "other-session" })).toHaveLength(0);

      expect(harness.getStrictViolations().length).toBeGreaterThanOrEqual(10);
      expect(() => harness.assertStrict()).toThrow(MockReplayStrictError);

      harness.clearStrictViolations();
      expect(harness.getStrictViolations()).toHaveLength(0);
      // Unused fixtures still fail assertStrict when failOnUnusedFixtures: true
      expect(() => harness.assertStrict()).toThrow(MockReplayStrictError);
      // Disabling failOnUnusedFixtures passes once violations are cleared
      expect(() => harness.assertStrict({ failOnUnusedFixtures: false })).not.toThrow();
    } finally {
      harness.uninstall();
    }
  });

  it("supports runtime setMode('strict'), throwOnRealtimeMiss: false, and opting out of specific strict flags", async () => {
    window.WebSocket = class StubWS {} as unknown as typeof WebSocket;
    window.EventSource = class StubES {} as unknown as typeof EventSource;
    const engine = new MockReplayEngine({
      mode: "replay",
      fixtures: [makeFixture("GET", "/api/once", { n: 1 })],
      strict: {
        enabled: false,
        throwOnRealtimeMiss: false
      }
    });
    expect(engine.isStrictMode()).toBe(false);

    // Runtime switch into strict mode activates strict sequence exhaustion automatically
    engine.setMode("strict");
    expect(engine.isStrictMode()).toBe(true);

    const harness = installHarness(engine);
    try {
      const r1 = await fetch("/api/once");
      expect(await r1.json()).toEqual({ n: 1 });
      await expect(fetch("/api/once")).rejects.toThrow(MockReplayStrictError);

      // WebSocket & SSE misses record strict violation without throwing synchronously when throwOnRealtimeMiss: false
      const wsClosed = new Promise<void>((resolve) => {
        const ws = new WebSocket("ws://localhost/ws/soft-miss");
        ws.onclose = () => resolve();
      });
      const sseErr = new Promise<void>((resolve) => {
        const es = new EventSource("http://localhost/sse/soft-miss");
        es.onerror = () => resolve();
      });
      await Promise.all([wsClosed, sseErr]);

      const kinds = harness.getStrictViolations().map((v) => v.kind);
      expect(kinds.filter((k) => k === "realtime-miss")).toHaveLength(2);
    } finally {
      harness.uninstall();
    }

    // Opting out of failOnMissing & failOnSequenceExhausted in strict mode falls back to MissError/SequenceExhaustedError
    const relaxedStrict = installHarness({
      mode: "strict",
      fixtures: [makeFixture("GET", "/api/item", { ok: true })],
      sequencing: { onExhausted: "error" },
      strict: {
        failOnMissing: false,
        failOnSequenceExhausted: false,
        failOnRealtimeMiss: false
      }
    });
    try {
      await expect(fetch("/api/missing")).rejects.toThrow(MockReplayMissError);
      await fetch("/api/item");
      await expect(fetch("/api/item")).rejects.toThrow(MockReplaySequenceExhaustedError);

      // XHR fallback when failOnMissing: false / failOnSequenceExhausted: false
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const xhrMiss = new XMLHttpRequest();
      xhrMiss.open("GET", "/api/missing-xhr", false);
      xhrMiss.send();
      expect(warnSpy).toHaveBeenCalled();

      const xhrExh = new XMLHttpRequest();
      xhrExh.open("GET", "/api/item", false);
      xhrExh.send();
      expect(relaxedStrict.getStrictViolations()).toHaveLength(0);

      // Request mismatch with empty closestMatches reasons branch covered cleanly
      const syntheticEngine = new MockReplayEngine({
        mode: "strict",
        fixtures: [makeFixture("POST", "/api/custom", { ok: true })],
        protocols: {
          custom: [
            {
              name: "empty-diff",
              detect: (r) => r.url.includes("/api/custom"),
              buildSignature: (r) => `ED::${JSON.stringify(r.body)}`,
              explainDiff: () => []
            }
          ]
        }
      });
      const h2 = installHarness(syntheticEngine);
      try {
        await expect(
          fetch("/api/custom", { method: "POST", body: JSON.stringify({ diff: 1 }) })
        ).rejects.toThrow(/request payload differs/);
      } finally {
        h2.uninstall();
      }
    } finally {
      relaxedStrict.uninstall();
    }
  });
});
