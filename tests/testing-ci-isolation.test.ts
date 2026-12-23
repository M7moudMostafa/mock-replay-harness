import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MockReplayConfigError,
  MockReplayEngine,
  MockReplayStrictError
} from "../src/core/index.js";
import {
  MockReplayAssertionError,
  assertAllFixturesUsed,
  assertNoMisses,
  assertNoStrictViolations,
  assertNotRequested,
  assertRealtimeReplayed,
  assertRequestCount,
  assertRequested,
  assertStrict,
  createIsolatedSessionId,
  extractEngine,
  formatTestSummary,
  getInteractions,
  getTestSummary,
  hashTestIdentifier,
  isCIEnvironment,
  matchesInteraction,
  mockReplayMatchers,
  registerMockReplayMatchers,
  resolveTestFixturePath,
  resolveTestMode,
  slugifyTestSegment
} from "../src/testing/index.js";

describe("CI Detection, Mode Resolution & Parallel Test Isolation", () => {
  it("detects CI environments across common providers and handles missing process", () => {
    expect(isCIEnvironment({})).toBe(false);
    expect(isCIEnvironment({ CI: "" })).toBe(false);
    expect(isCIEnvironment({ CI: "false" })).toBe(false);
    expect(isCIEnvironment({ CI: "0" })).toBe(false);
    expect(isCIEnvironment({ CI: "true" })).toBe(true);
    expect(isCIEnvironment({ GITHUB_ACTIONS: "true" })).toBe(true);
    expect(isCIEnvironment({ GITLAB_CI: "true" })).toBe(true);
    expect(isCIEnvironment({ CIRCLECI: "true" })).toBe(true);
    expect(typeof isCIEnvironment()).toBe("boolean");

    const origProcess = globalThis.process;
    try {
      Object.defineProperty(globalThis, "process", { value: undefined, configurable: true });
      expect(isCIEnvironment()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, "process", { value: origProcess, configurable: true });
    }
  });

  it("resolves safe test modes across local development and CI pipelines", () => {
    expect(resolveTestMode({ ci: false, env: {} })).toBe("replay");
    expect(resolveTestMode({ ci: false, strict: true, env: {} })).toBe("strict");
    expect(resolveTestMode({ ci: true, env: {} })).toBe("strict");
    expect(resolveTestMode({ ci: true, mode: "auto", env: {} })).toBe("strict");
    expect(resolveTestMode({ ci: true, mode: "auto", strictInCI: false, env: {} })).toBe("auto");
    expect(resolveTestMode({ ci: true, mode: "replay", env: {} })).toBe("replay");
    expect(() => resolveTestMode({ ci: true, mode: "record", env: {} })).toThrow(
      MockReplayConfigError
    );
    expect(resolveTestMode({ ci: true, mode: "record", disallowRecordInCI: false, env: {} })).toBe(
      "record"
    );
    expect(resolveTestMode({ env: { CI: "true", MOCK_REPLAY_MODE: "replay" } })).toBe("replay");
  });

  it("produces collision-free deterministic slugs, hashes, fixture paths, and isolated session IDs", () => {
    expect(slugifyTestSegment("  GET /api/users?role=admin  ")).toBe("get-api-users-role-admin");
    expect(slugifyTestSegment("!!!")).toBe("test");
    expect(slugifyTestSegment("a".repeat(100), 10)).toBe("a".repeat(10));
    expect(slugifyTestSegment("a-b", 2)).toBe("a");
    expect(slugifyTestSegment("----", 2)).toBe("test");
    expect(hashTestIdentifier("GET /a/b")).not.toBe(hashTestIdentifier("GET /a-b"));
    expect(hashTestIdentifier("stable")).toBe(hashTestIdentifier("stable"));

    expect(resolveTestFixturePath()).toBeNull();
    expect(resolveTestFixturePath({ fixtureFile: "custom.json", rootDir: "/repo" })).toBe(
      path.resolve("/repo", "custom.json")
    );
    expect(
      resolveTestFixturePath({ fixturesDir: "fixtures", isolateFixtures: false, rootDir: "/repo" })
    ).toBe(path.resolve("/repo", "fixtures/mock-replay-session.json"));

    const withFile = resolveTestFixturePath({
      fixturesDir: "fixtures",
      testFile: "tests/checkout.spec.ts",
      testName: "completes order",
      rootDir: "/repo"
    });
    expect(withFile).toContain(path.join("fixtures", "checkout-spec", "completes-order-"));

    const withoutFile = resolveTestFixturePath({
      fixturesDir: "fixtures",
      isolateFixtures: true,
      rootDir: "/repo"
    });
    expect(withoutFile).toContain(path.join("fixtures", "default-test-"));

    const s1 = createIsolatedSessionId("My Test", 2);
    const s2 = createIsolatedSessionId();
    expect(s1).toContain("mrh-my-test-w2-");
    expect(s2).toContain("mrh-test-");
    expect(s1).not.toBe(s2);
  });
});

describe("Reusable Testing Assertions & Vitest Custom Matchers", () => {
  it("supports all interaction matchers, count assertions, summaries, and custom matchers", async () => {
    const engine = new MockReplayEngine({
      mode: "replay",
      fixtures: [
        {
          signature: "GET::/api/users::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "/api/users", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { users: [] } }
        },
        {
          signature: "POST::/api/orders::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "POST", url: "/api/orders", headers: {}, body: null },
          response: { status: 201, headers: {}, body: { id: 1 } }
        }
      ],
      realtimeSessions: [
        {
          id: "ws-1",
          kind: "websocket",
          signature: "WS::/ws/chat",
          url: "/ws/chat",
          events: []
        },
        {
          id: "sse-1",
          kind: "sse",
          signature: "SSE::/sse/feed",
          url: "/sse/feed",
          events: []
        }
      ]
    });

    expect(extractEngine(engine)).toBe(engine);
    expect(extractEngine({ engine })).toBe(engine);
    expect(() => extractEngine({} as unknown as MockReplayEngine)).toThrow(
      MockReplayAssertionError
    );

    const errWithDetails = new MockReplayAssertionError("mismatch", { expected: 1, actual: 2 });
    expect(errWithDetails.code).toBe("MOCK_REPLAY_ASSERTION_ERROR");
    expect(errWithDetails.expected).toBe(1);
    expect(errWithDetails.actual).toBe(2);

    // Empty history assertions fail with clear message
    expect(() => assertRequested(engine, "/api/users")).toThrow(MockReplayAssertionError);
    expect(() => assertRequested(engine, { url: "/literal-url" })).toThrow(
      MockReplayAssertionError
    );
    expect(() => assertRequested(engine, () => true)).toThrow(MockReplayAssertionError);
    const namedPred = function onlyOrders() {
      return false;
    };
    expect(() => assertRequested(engine, namedPred)).toThrow(/predicate\(onlyOrders\)/);
    expect(() => assertRequested(engine, {})).toThrow(/any request/);

    // Simulate interactions across two sessions
    const hit1 = engine.findMatch({ method: "GET", url: "/api/users" });
    engine.notifyHit(hit1.entry!, {
      sessionId: hit1.sessionId,
      method: "GET",
      url: "/api/users",
      sequenceIndex: 0,
      occurrence: 1
    });

    const s2 = engine.createSession("other");
    const hit2 = s2.findMatch({ method: "POST", url: "/api/orders" });
    engine.notifyHit(hit2.entry!, {
      sessionId: "other",
      method: "POST",
      url: "/api/orders",
      sequenceIndex: 0,
      occurrence: 1
    });

    // Interactions & matching checks
    expect(getInteractions(engine)).toHaveLength(1);
    expect(getInteractions(engine, { allSessions: true })).toHaveLength(2);
    expect(getInteractions(engine, { allSessions: true, matcher: /orders/ })).toHaveLength(1);

    const sampleEntry = getInteractions(engine)[0];
    expect(matchesInteraction(sampleEntry, "/api/users")).toBe(true);
    expect(matchesInteraction(sampleEntry, /users/)).toBe(true);
    expect(matchesInteraction(sampleEntry, (e) => e.status === 200)).toBe(true);
    expect(matchesInteraction(sampleEntry, { method: "POST" })).toBe(false);
    expect(matchesInteraction(sampleEntry, { url: "/nope" })).toBe(false);
    expect(matchesInteraction(sampleEntry, { status: 404 })).toBe(false);
    expect(matchesInteraction(sampleEntry, { signature: "OTHER" })).toBe(false);
    expect(matchesInteraction(sampleEntry, { type: "record" })).toBe(false);
    expect(matchesInteraction(sampleEntry, { sessionId: "wrong" })).toBe(false);
    expect(
      matchesInteraction(sampleEntry, {
        method: "get",
        url: "/api/users",
        status: 200,
        signature: "GET::/api/users::null",
        type: "replay",
        sessionId: "default"
      })
    ).toBe(true);

    // Passing assertions
    expect(assertRequested(engine, "/api/users")).toHaveLength(1);
    expect(assertRequestCount(engine, { method: "GET", url: /users/ }, 1)).toHaveLength(1);
    assertNotRequested(engine, "/api/never");
    assertNoMisses(engine);
    assertNoStrictViolations(engine);
    assertAllFixturesUsed(engine);
    assertStrict(engine);

    // Count assertion failures (times, minTimes, maxTimes)
    expect(() =>
      assertRequested(
        engine,
        {
          type: "replay",
          method: "GET",
          url: /users/,
          status: 200,
          signature: "GET::/api/users::null",
          sessionId: "default"
        },
        { times: 2 }
      )
    ).toThrow(MockReplayAssertionError);
    expect(() => assertRequested(engine, "/api/users", { minTimes: 2 })).toThrow(
      MockReplayAssertionError
    );
    expect(() => assertRequested(engine, "/api/users", { maxTimes: 0 })).toThrow(
      MockReplayAssertionError
    );
    expect(() => assertRequested(engine, "/api/users", { type: "record" })).toThrow(
      MockReplayAssertionError
    );

    // Realtime replay assertions
    expect(() => assertRealtimeReplayed(engine)).toThrow(MockReplayAssertionError);
    expect(() => assertRealtimeReplayed(engine, "websocket")).toThrow(MockReplayAssertionError);
    expect(() => assertRealtimeReplayed(engine, "sse")).toThrow(MockReplayAssertionError);

    engine.realtime.findMatch("websocket", "/ws/chat");
    engine.realtime.findMatch("sse", "/sse/feed");
    assertRealtimeReplayed(engine);
    assertRealtimeReplayed(engine, "websocket", 1);
    assertRealtimeReplayed(engine, "sse", 1);

    // Summary & formatting (strict off and strict on)
    const summaryOff = getTestSummary(engine);
    expect(formatTestSummary(summaryOff)).toContain("strict: off");
    engine.setMode("strict");
    expect(formatTestSummary(getTestSummary(engine))).toContain("strict: on");

    // Misses, unused fixtures, and strict violations failures
    engine.loadFixtures([
      {
        signature: "GET::/api/unused::null",
        recordedAt: "2026-12-23T00:00:00Z",
        request: { method: "GET", url: "/api/unused", headers: {}, body: null },
        response: { status: 200, headers: {}, body: null }
      }
    ]);
    expect(() => assertAllFixturesUsed(engine)).toThrow(MockReplayAssertionError);

    engine.notifyMiss("GET::/api/miss::null", { method: "GET", url: "/api/miss" });
    expect(() => assertNoMisses(engine)).toThrow(MockReplayAssertionError);

    engine.recordStrictViolation({ kind: "missing-fixture", message: "boom" });
    expect(() => assertNoStrictViolations(engine)).toThrow(MockReplayStrictError);

    // Custom Vitest matchers (register + both pass and fail messages!)
    let registered: Record<string, unknown> = {};
    registerMockReplayMatchers({
      extend(m) {
        registered = m;
      }
    });
    expect(Object.keys(registered)).toEqual(Object.keys(mockReplayMatchers));

    const r1 = mockReplayMatchers.toHaveReplayed(engine, "/api/users");
    expect(r1.pass).toBe(true);
    expect(r1.message()).toContain("NOT to have replayed");
    const r1Fail = mockReplayMatchers.toHaveReplayed(engine, "/api/nope", { times: 1 });
    expect(r1Fail.pass).toBe(false);
    expect(r1Fail.message()).toContain("exactly 1 time(s)");

    const r2 = mockReplayMatchers.toHaveRequested(engine, "/api/users", {
      minTimes: 1,
      maxTimes: 2
    });
    expect(r2.pass).toBe(true);
    expect(r2.message()).toContain("at least 1 and at most 2");
    const r2Fail = mockReplayMatchers.toHaveRequested(engine, "/api/users", { minTimes: 5 });
    expect(r2Fail.pass).toBe(false);
    expect(r2Fail.message()).toContain("at least 5");

    const r2MaxOnly = mockReplayMatchers.toHaveRequested(engine, "/api/users", { maxTimes: 0 });
    expect(r2MaxOnly.pass).toBe(false);
    expect(r2MaxOnly.message()).toContain("at most 0");

    const rMissFail = mockReplayMatchers.toHaveNoMissedRequests(engine);
    expect(rMissFail.pass).toBe(false);
    expect(rMissFail.message()).toContain("Expected zero missed");

    const rStrictFail = mockReplayMatchers.toHaveNoStrictViolations(engine);
    expect(rStrictFail.pass).toBe(false);
    expect(rStrictFail.message()).toContain("Expected zero strict violations");

    const rUnusedFail = mockReplayMatchers.toHaveUsedAllFixtures(engine);
    expect(rUnusedFail.pass).toBe(false);
    expect(rUnusedFail.message()).toContain("remained unused");

    const rRtPass = mockReplayMatchers.toHaveReplayedRealtime(engine);
    expect(rRtPass.pass).toBe(true);
    expect(rRtPass.message()).toContain("Expected fewer than 1 real-time");
    const rRtWsFail = mockReplayMatchers.toHaveReplayedRealtime(engine, "websocket", 5);
    expect(rRtWsFail.pass).toBe(false);
    expect(rRtWsFail.message()).toContain("WebSocket");
    const rRtSsePass = mockReplayMatchers.toHaveReplayedRealtime(engine, "sse", 1);
    expect(rRtSsePass.pass).toBe(true);
    expect(rRtSsePass.message()).toContain("SSE");

    // Clean engine passes the negative-message branches
    const clean = new MockReplayEngine({ mode: "replay" });
    expect(mockReplayMatchers.toHaveNoMissedRequests(clean).pass).toBe(true);
    expect(mockReplayMatchers.toHaveNoMissedRequests(clean).message()).toContain(
      "at least one missed"
    );
    expect(mockReplayMatchers.toHaveNoStrictViolations(clean).pass).toBe(true);
    expect(mockReplayMatchers.toHaveNoStrictViolations(clean).message()).toContain(
      "to have strict violations"
    );
    expect(mockReplayMatchers.toHaveUsedAllFixtures(clean).pass).toBe(true);
    expect(mockReplayMatchers.toHaveUsedAllFixtures(clean).message()).toContain("remain unused");
  });
});
