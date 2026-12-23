import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import {
  MockReplayConfigError,
  type FixtureEntry,
  type RealtimeSessionRecord
} from "../src/core/index.js";
import {
  MockReplayAssertionError,
  MockReplayStrictError,
  createVitestFixture,
  createVitestHarness,
  registerMockReplayMatchers,
  setupMockReplay,
  withMockReplay
} from "../src/vitest/index.js";

registerMockReplayMatchers(expect);

const origFetch = globalThis.fetch;
const origXHR = globalThis.XMLHttpRequest;
const origWS = globalThis.WebSocket;
const origES = globalThis.EventSource;
const tempDirs: string[] = [];

function makeTempDir(prefix = "mrh-vitest-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFixture(method: string, url: string, body: unknown): FixtureEntry {
  return {
    signature: `${method}::${url}::null`,
    recordedAt: "2026-12-23T00:00:00Z",
    sequenceIndex: 0,
    request: { method, url, headers: {}, body: null },
    response: { status: 200, statusText: "OK", headers: {}, body }
  };
}

afterEach(() => {
  globalThis.fetch = origFetch;
  if (origXHR !== undefined) {
    globalThis.XMLHttpRequest = origXHR;
  } else {
    Reflect.deleteProperty(globalThis, "XMLHttpRequest");
  }
  if (origWS !== undefined) {
    globalThis.WebSocket = origWS;
  } else {
    Reflect.deleteProperty(globalThis, "WebSocket");
  }
  if (origES !== undefined) {
    globalThis.EventSource = origES;
  } else {
    Reflect.deleteProperty(globalThis, "EventSource");
  }
  delete process.env.MOCK_REPLAY_SCENARIO;
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Vitest Integration — createVitestHarness & Full Multi-Protocol Isolation", () => {
  it("records and replays REST, JSON-RPC 2.0, GraphQL, WebSocket, and SSE in isolated per-test fixture files", async () => {
    const dir = makeTempDir();

    const liveSpy = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
      if (url.endsWith("/rpc")) {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", result: { method: body.method }, id: body.id }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.endsWith("/graphql")) {
        return new Response(JSON.stringify({ data: { viewer: { name: "Ada" } } }), {
          status: 200,
          headers: { "content-type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ status: "live-ok" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    });
    globalThis.fetch = liveSpy;

    // 1. Record into an isolated per-test fixture file
    const onRecordSpy = vi.fn();
    const onRtRecordSpy = vi.fn();
    const recorder = createVitestHarness({
      mode: "record",
      ci: false,
      fixturesDir: dir,
      testFile: "tests/dashboard.test.ts",
      testName: "loads dashboard data",
      onRecord: onRecordSpy,
      realtime: { onRecord: onRtRecordSpy }
    });

    try {
      await fetch("http://api.test/health");
      await fetch("http://api.test/rpc", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "getStatus", id: 1 })
      });
      await fetch("http://api.test/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "query Viewer { viewer { name } }" })
      });
      await recorder.engine.realtime.recordSession({
        id: "ws-dash",
        kind: "websocket",
        url: "ws://api.test/live",
        events: [
          { seq: 0, offsetMs: 0, type: "open" },
          {
            seq: 1,
            offsetMs: 10,
            type: "message",
            direction: "incoming",
            dataType: "text",
            data: "hello-ws"
          }
        ]
      });
      await recorder.engine.realtime.recordSession({
        id: "sse-dash",
        kind: "sse",
        url: "http://api.test/events",
        events: [
          { seq: 0, offsetMs: 0, type: "open" },
          { seq: 1, offsetMs: 10, type: "event", eventType: "update", data: "hello-sse" }
        ]
      });
      expect(onRecordSpy).toHaveBeenCalledTimes(3);
      expect(onRtRecordSpy).toHaveBeenCalledTimes(2);
      expect(recorder.fixturePath).not.toBeNull();
      expect(fs.existsSync(recorder.fixturePath!)).toBe(true);
    } finally {
      recorder.uninstall();
      recorder.uninstall(); // idempotent
    }

    // 2. Replay completely offline in strict CI mode with zero browser globals
    globalThis.fetch = vi.fn(() => {
      throw new Error("Live network disabled in CI!");
    });
    Reflect.deleteProperty(globalThis, "WebSocket");
    Reflect.deleteProperty(globalThis, "EventSource");

    const replayer = createVitestHarness({
      ci: true,
      fixturesDir: dir,
      testFile: "tests/dashboard.test.ts",
      testName: "loads dashboard data"
    });

    try {
      expect(replayer.isCI).toBe(true);
      expect(replayer.getMode()).toBe("strict");
      expect(replayer.isStrictMode()).toBe(true);

      const restRes = await fetch("http://api.test/health");
      expect(await restRes.json()).toEqual({ status: "live-ok" });

      const rpcRes = await fetch("http://api.test/rpc", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "getStatus", id: 99 })
      });
      expect(await rpcRes.json()).toEqual({
        jsonrpc: "2.0",
        result: { method: "getStatus" },
        id: 99
      });

      const gqlRes = await fetch("http://api.test/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "query Viewer {\n  viewer { name }\n}" })
      });
      expect(await gqlRes.json()).toEqual({ data: { viewer: { name: "Ada" } } });

      // Instant deterministic WS & SSE replay in Node.js without browser globals
      const wsData = await new Promise<string>((resolve) => {
        const ws = new WebSocket("ws://api.test/live");
        ws.onmessage = (ev) => {
          ws.close();
          resolve(String(ev.data));
        };
      });
      expect(wsData).toBe("hello-ws");

      const sseData = await new Promise<string>((resolve) => {
        const es = new EventSource("http://api.test/events");
        es.addEventListener("update", (ev) => {
          es.close();
          resolve(String(ev.data));
        });
      });
      expect(sseData).toBe("hello-sse");

      // Assertions & Vitest custom matchers
      replayer.assertRequested("http://api.test/health", { times: 1 });
      replayer.assertRequestCount({ method: "POST", url: /graphql/ }, 1);
      replayer.assertNotRequested("/never-called");
      replayer.assertNoMisses();
      replayer.assertNoStrictViolations();
      replayer.assertAllFixturesUsed();
      replayer.assertRealtimeReplayed("websocket", 1);
      replayer.assertRealtimeReplayed("sse", 1);
      expect(replayer.formatSummary()).toContain("strict: on");

      const expectReplayer = expect(replayer) as unknown as {
        toHaveReplayed(m: string): void;
        toHaveRequested(m: RegExp): void;
        toHaveNoMissedRequests(): void;
        toHaveNoStrictViolations(): void;
        toHaveUsedAllFixtures(): void;
        toHaveReplayedRealtime(kind?: string): void;
      };
      expectReplayer.toHaveReplayed("http://api.test/health");
      expectReplayer.toHaveRequested(/rpc/);
      expectReplayer.toHaveNoMissedRequests();
      expectReplayer.toHaveNoStrictViolations();
      expectReplayer.toHaveUsedAllFixtures();
      expectReplayer.toHaveReplayedRealtime("websocket");

      replayer.teardown();
    } finally {
      replayer.uninstall();
    }
    expect(globalThis.WebSocket).toBeUndefined();
    expect(globalThis.EventSource).toBeUndefined();
  });

  it("supports parallel isolated test fixtures, XHR/Node HTTP interception, readOnly, saveFixtures, and every controller method", async () => {
    const dir = makeTempDir();
    process.env.MOCK_REPLAY_SCENARIO = "ci-scenario";

    // Fake XHR global to cover interceptXHR path cleanly in Node env
    globalThis.XMLHttpRequest = class FakeXHR {} as unknown as typeof XMLHttpRequest;

    const sharedFile = path.join(dir, "shared.json");
    const h = createVitestHarness({
      mode: "replay",
      ci: false,
      fixtureFile: sharedFile,
      isolateSession: false,
      interceptNodeHttp: true,
      realtime: false,
      fixtures: [makeFixture("GET", "http://node.test/a", { ok: true })]
    });

    try {
      expect(h.sessionId).toBe("default");
      expect(h.getScenario()).toBe("ci-scenario");

      // Verify node:http interception works inside Vitest harness
      const nodeBody = await new Promise<string>((resolve, reject) => {
        http
          .get("http://node.test/a", (res) => {
            let out = "";
            res.on("data", (c: Buffer) => (out += c.toString()));
            res.on("end", () => resolve(out));
          })
          .on("error", reject);
      });
      expect(JSON.parse(nodeBody)).toEqual({ ok: true });

      // Exercise every delegating controller method
      h.setMode("strict");
      h.setMode("replay");
      h.setScenario("default");
      expect(h.listScenarios()).toContain("default");
      expect(h.getFixtures()).toHaveLength(1);
      expect(h.getFixtureSequence("GET::http://node.test/a::null")).toHaveLength(1);
      expect(h.hasFixture({ method: "GET", url: "http://node.test/a" })).toBe(true);
      expect(h.exportFixtures().fixtures).toHaveLength(1);
      expect(h.getStats().hits).toBe(1);
      h.resetStats();

      const sess = h.createSession("sub");
      expect(h.getSession("sub")).toBe(sess);
      expect(h.getActiveSession().id).toBe("default");
      expect(h.getActiveSessionId()).toBe("default");
      h.setActiveSession("sub");
      expect(h.listSessions()).toContain("sub");
      expect(h.resetSession("sub")).toBe(true);
      expect(h.resetSequence()).toBe(true);
      expect(h.getSessionHistory("sub")).toEqual([]);
      h.resetAllSessions();
      expect(h.deleteSession("sub")).toBe(true);

      h.registerProtocol({ name: "v-proto", detect: () => false, buildSignature: () => "X" });
      expect(h.listProtocols()).toContain("v-proto");
      expect(h.detectProtocol({ method: "GET", url: "/x" }).protocol).toBe("rest");
      expect(h.explainMiss({ method: "GET", url: "/x" }).protocol).toBe("rest");

      const rtSess: RealtimeSessionRecord = {
        id: "rt-1",
        kind: "websocket",
        signature: "WS::/x",
        url: "/x",
        events: []
      };
      h.loadRealtimeSessions([rtSess]);
      expect(h.getRealtimeSessions()).toHaveLength(1);
      expect(h.getActiveConnections()).toEqual([]);
      h.setReplaySpeed(4);
      expect(h.getRealtimeStats().activeConnections).toBe(0);
      h.resetRealtime();
      h.stopAllRealtime();

      h.saveFixtures();
      expect(fs.existsSync(sharedFile)).toBe(true);
      expect(h.reloadFixtures()).toHaveLength(1);
      h.clearRealtimeSessions();
      h.clearFixtures();
      h.loadFixtures([makeFixture("GET", "/reloaded", { ok: 1 })]);
      expect(h.getInteractions()).toEqual([]);
      expect(h.getStrictViolations()).toEqual([]);
      h.clearStrictViolations();
      expect(h.getUnusedFixtures()).toHaveLength(1);
      h.assertStrict();
      expect(h.getSummary().totalFixtures).toBe(1);
      h.reset();
    } finally {
      h.uninstall();
    }

    // Read-only & no-store saveFixtures/reloadFixtures no-ops + shared fixturesDir (isolateFixtures: false) + explicit realtime speed
    const memOnly = createVitestHarness({
      ci: false,
      readOnly: true,
      realtime: { speed: 2 }
    });
    expect(memOnly.reloadFixtures()).toEqual([]);
    memOnly.saveFixtures();
    memOnly.uninstall();

    const sharedDirHarness = createVitestHarness({
      ci: false,
      fixturesDir: dir,
      isolateFixtures: false,
      strict: true,
      sessionId: "custom-sess",
      scenario: "explicit-scen"
    });
    expect(sharedDirHarness.isStrictMode()).toBe(true);
    expect(sharedDirHarness.sessionId).toBe("custom-sess");
    expect(sharedDirHarness.getScenario()).toBe("explicit-scen");
    sharedDirHarness.uninstall();

    const statefulSessHarness = createVitestHarness({
      ci: false,
      stateful: { defaultSessionId: "st-sess", scenario: "st-scen" },
      strict: { enabled: true }
    });
    expect(statefulSessHarness.sessionId).toBe("st-sess");
    expect(statefulSessHarness.getScenario()).toBe("st-scen");
    statefulSessHarness.uninstall();

    // Default createVitestHarness() no-arg call (covers default options & env CI detection)
    const bareDefault = createVitestHarness({ env: {} });
    bareDefault.uninstall();

    // Parallel isolated fixture recording has zero file collisions
    const parallelDir = makeTempDir("mrh-parallel-");
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return new Response(JSON.stringify({ url }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    });

    const paths = await Promise.all(
      ["test alpha", "test beta", "test gamma"].map(async (name, idx) => {
        const harness = createVitestHarness({
          mode: "record",
          ci: false,
          fixturesDir: parallelDir,
          testName: name,
          workerId: idx,
          interceptFetch: false
        });
        try {
          await harness.engine.record(
            { method: "GET", url: `http://parallel.test/${idx}` },
            { status: 200, headers: {}, body: { idx } }
          );
          return harness.fixturePath!;
        } finally {
          harness.uninstall();
        }
      })
    );
    expect(new Set(paths).size).toBe(3);
    for (const p of paths) {
      expect(fs.existsSync(p)).toBe(true);
    }
  });

  it("supports withMockReplay scoped helper including error teardown and strict verification", async () => {
    const result = await withMockReplay(
      {
        mode: "strict",
        ci: false,
        fixtures: [makeFixture("GET", "http://scoped.test/ok", { value: 42 })]
      },
      async (harness) => {
        const res = await fetch("http://scoped.test/ok");
        harness.assertRequested("http://scoped.test/ok");
        return (await res.json()) as { value: number };
      }
    );
    expect(result).toEqual({ value: 42 });

    // Non-strict withMockReplay skips verifyOnTeardown cleanly
    expect(await withMockReplay({ mode: "replay", ci: false, fixtures: [] }, () => "ok")).toBe(
      "ok"
    );

    // Callback failure skips strict teardown verification while still restoring fetch
    await expect(
      withMockReplay({ mode: "strict", ci: false, fixtures: [] }, async () => {
        throw new Error("user-test-error");
      })
    ).rejects.toThrow("user-test-error");
    expect(globalThis.fetch).toBe(origFetch);

    // Strict unused fixture fails on normal exit and still restores fetch
    await expect(
      withMockReplay(
        {
          mode: "strict",
          ci: false,
          strict: { failOnUnusedFixtures: true },
          fixtures: [makeFixture("GET", "http://scoped.test/unused", { ok: true })]
        },
        async () => {}
      )
    ).rejects.toThrow(MockReplayStrictError);
    expect(globalThis.fetch).toBe(origFetch);
  });
});

describe("Vitest Integration — setupMockReplay Suite Hooks", () => {
  const suiteMock = setupMockReplay({
    hooks: { beforeEach, afterEach },
    mode: "strict",
    ci: false,
    fixtures: [makeFixture("GET", "http://suite.test/items", { items: [1, 2, 3] })],
    realtimeSessions: [
      {
        id: "ws-suite",
        kind: "websocket",
        signature: "WS::ws://suite.test/ws",
        url: "ws://suite.test/ws",
        events: [{ seq: 0, offsetMs: 0, type: "open" }]
      }
    ]
  });

  it("provides a fresh isolated harness inside each test via suite proxy methods", async () => {
    expect(suiteMock.isActive).toBe(true);
    expect(suiteMock.getEngine()).toBe(suiteMock.current.engine);
    suiteMock.setScenario("default");
    suiteMock.setMode("strict");
    suiteMock.loadFixtures([]);
    suiteMock.loadRealtimeSessions([]);

    const res = await fetch("http://suite.test/items");
    expect(await res.json()).toEqual({ items: [1, 2, 3] });

    const ws = new WebSocket("ws://suite.test/ws");
    await new Promise<void>((resolve) => {
      ws.onopen = () => {
        ws.close();
        resolve();
      };
    });

    suiteMock.assertRequested("http://suite.test/items");
    suiteMock.assertNotRequested("/other");
    suiteMock.assertRequestCount("http://suite.test/items", 1);
    suiteMock.assertNoMisses();
    suiteMock.assertNoStrictViolations();
    suiteMock.assertAllFixturesUsed();
    suiteMock.assertRealtimeReplayed("websocket", 1);
    suiteMock.assertStrict();
    expect(suiteMock.getSummary().stats.hits).toBe(1);
  });

  it("handles missing hooks, global hooks auto-detection, inactive proxy access, and failed task teardown", () => {
    expect(() => setupMockReplay()).toThrow(MockReplayConfigError);

    // Auto-detect global beforeEach/afterEach (and reject partial globals)
    const registeredBefore: Array<(ctx?: unknown) => void> = [];
    const registeredAfter: Array<(ctx?: unknown) => void> = [];
    const g = globalThis as unknown as Record<string, unknown>;
    g.beforeEach = (fn: (ctx?: unknown) => void) => registeredBefore.push(fn);
    expect(() => setupMockReplay()).toThrow(MockReplayConfigError);
    g.afterEach = (fn: (ctx?: unknown) => void) => registeredAfter.push(fn);

    try {
      const globalSuite = setupMockReplay({ mode: "strict", ci: false });
      expect(globalSuite.isActive).toBe(false);
      expect(() => globalSuite.current).toThrow(MockReplayAssertionError);

      // afterEach before beforeEach is a clean no-op
      registeredAfter[0]();

      registeredBefore[0]({ task: { name: "g-test", file: { name: "g.test.ts" } } });
      expect(globalSuite.isActive).toBe(true);
      globalSuite.getEngine().recordStrictViolation({ kind: "missing-fixture", message: "fail" });

      // Failed test task skips strict verification in afterEach
      registeredAfter[0]({ task: { result: { state: "fail" } } });
      expect(globalSuite.isActive).toBe(false);

      // Explicit testName & testFile on setupMockReplay are preserved over task metadata
      const pinnedSuite = setupMockReplay({
        mode: "replay",
        ci: false,
        testName: "pinned-name",
        testFile: "pinned.test.ts"
      });
      registeredBefore[1]({ task: { name: "ignored", file: { filepath: "ignored.ts" } } });
      expect(pinnedSuite.current.sessionId).toContain("pinned-name");
      registeredAfter[1]({ task: {} });
    } finally {
      Reflect.deleteProperty(globalThis, "beforeEach");
      Reflect.deleteProperty(globalThis, "afterEach");
    }
  });
});

describe("Vitest Integration — test.extend() createVitestFixture", () => {
  const fixtureTest = test.extend({
    mockReplay: createVitestFixture({
      mode: "strict",
      ci: false,
      fixtures: [makeFixture("GET", "http://fixture.test/user", { name: "Grace" })]
    })
  });

  fixtureTest(
    "injects an isolated per-test mockReplay fixture automatically",
    async ({ mockReplay }) => {
      const res = await fetch("http://fixture.test/user");
      expect(await res.json()).toEqual({ name: "Grace" });
      mockReplay.assertRequested({ method: "GET", url: /user/ });
      mockReplay.assertAllFixturesUsed();
    }
  );

  it("cleans up fixture cleanly when user test throws inside createVitestFixture", async () => {
    const fixtureFn = createVitestFixture({
      mode: "strict",
      ci: false,
      testName: "fixed-t",
      testFile: "fixed.test.ts"
    });
    await expect(
      fixtureFn({ task: { name: "boom", file: { name: "a.test.ts" } } }, async () => {
        throw new Error("fixture-test-boom");
      })
    ).rejects.toThrow("fixture-test-boom");

    const fileNameFallback = createVitestFixture({ mode: "replay", ci: false });
    await fileNameFallback(
      { task: { name: "n", file: { name: "fallback.test.ts" } } },
      async () => {}
    );
    expect(globalThis.fetch).toBe(origFetch);
  });
});
