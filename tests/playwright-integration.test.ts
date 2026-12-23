import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockReplayConfigError,
  type FixtureEntry,
  type RealtimeSessionRecord
} from "../src/core/index.js";
import {
  MockReplayStrictError,
  attachPlaywrightHarness,
  createPlaywrightFixture,
  createPlaywrightInitScript,
  type PlaywrightAPIResponseLike,
  type PlaywrightFulfillOptions,
  type PlaywrightRouteLike,
  type PlaywrightRouteUrlPattern,
  type PlaywrightTargetLike,
  type PlaywrightWebSocketRouteLike,
  type PlaywrightWebSocketServerLike
} from "../src/playwright/index.js";

const origFetch = globalThis.fetch;
const tempDirs: string[] = [];

function makeTempDir(prefix = "mrh-pw-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface SimulatedRouteResult {
  action: "fulfill" | "continue" | "abort" | "none";
  fulfilled?: PlaywrightFulfillOptions;
  abortReason?: string;
}

interface FakePlaywrightPage extends PlaywrightTargetLike {
  initScripts: string[];
  routeCount: number;
  dispatchHttp(req: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    postData?: string | null;
    liveResponse?: {
      status?: number;
      statusText?: string;
      headers?: Record<string, string>;
      text?: string;
    };
  }): Promise<SimulatedRouteResult>;
  dispatchWebSocket(url: string): {
    clientSentToBrowser: Array<string | Uint8Array>;
    serverReceived: Array<string | Uint8Array>;
    browserClosed: Array<{ code?: number; reason?: string }>;
    serverClosed: Array<{ code?: number; reason?: string }>;
    sendFromBrowser(data: string | Uint8Array): void;
    sendFromServer(data: string | Uint8Array): void;
    closeFromBrowser(code?: number, reason?: string): void;
    closeFromServer(code?: number, reason?: string): void;
  };
}

function createFakePlaywrightTarget(
  options: { withWebSocket?: boolean; withInitScript?: boolean } = {}
): FakePlaywrightPage {
  const httpRoutes: Array<{
    pattern: PlaywrightRouteUrlPattern;
    handler: (route: PlaywrightRouteLike) => Promise<void> | void;
  }> = [];
  let wsHandler: ((ws: PlaywrightWebSocketRouteLike) => Promise<void> | void) | null = null;
  const initScripts: string[] = [];

  const target: FakePlaywrightPage = {
    initScripts,
    get routeCount() {
      return httpRoutes.length;
    },
    async route(pattern, handler) {
      httpRoutes.push({ pattern, handler });
    },
    async unroute(_pattern, handler) {
      for (let i = httpRoutes.length - 1; i >= 0; i--) {
        if (!handler || httpRoutes[i].handler === handler) {
          httpRoutes.splice(i, 1);
        }
      }
    },
    ...(options.withWebSocket !== false
      ? {
          async routeWebSocket(_pattern, handler) {
            wsHandler = handler;
          }
        }
      : {}),
    ...(options.withInitScript !== false
      ? {
          async addInitScript(script: string) {
            initScripts.push(script);
          }
        }
      : {}),
    async dispatchHttp(reqSpec) {
      const result: SimulatedRouteResult = { action: "none" };
      const route: PlaywrightRouteLike = {
        request: () => ({
          url: () => reqSpec.url,
          method: () => reqSpec.method ?? "GET",
          headers: () => reqSpec.headers ?? {},
          postData: () => reqSpec.postData ?? null
        }),
        continue: async () => {
          result.action = "continue";
        },
        abort: async (reason) => {
          result.action = "abort";
          result.abortReason = reason;
        },
        fulfill: async (payload) => {
          result.action = "fulfill";
          result.fulfilled = payload;
        },
        fetch: async (): Promise<PlaywrightAPIResponseLike> => {
          const live = reqSpec.liveResponse ?? {};
          return {
            status: () => live.status ?? 200,
            statusText: () => live.statusText ?? "OK",
            headers: () => live.headers ?? { "content-type": "application/json" },
            text: async () => live.text ?? '{"ok":true}'
          };
        }
      };

      const active = httpRoutes[httpRoutes.length - 1];
      if (active) {
        await active.handler(route);
      }
      return result;
    },
    dispatchWebSocket(url: string) {
      const clientSentToBrowser: Array<string | Uint8Array> = [];
      const serverReceived: Array<string | Uint8Array> = [];
      const browserClosed: Array<{ code?: number; reason?: string }> = [];
      const serverClosed: Array<{ code?: number; reason?: string }> = [];
      const clientMsgListeners: Array<(data: string | Uint8Array) => void> = [];
      const clientCloseListeners: Array<(code?: number, reason?: string) => void> = [];
      const serverMsgListeners: Array<(data: string | Uint8Array) => void> = [];
      const serverCloseListeners: Array<(code?: number, reason?: string) => void> = [];

      const serverStub: PlaywrightWebSocketServerLike = {
        send: (data) => serverReceived.push(data),
        onMessage: (fn) => serverMsgListeners.push(fn),
        onClose: (fn) => serverCloseListeners.push(fn),
        close: (opts) => {
          serverClosed.push(opts ?? {});
        }
      };

      const wsRoute: PlaywrightWebSocketRouteLike = {
        url: () => url,
        send: (data) => clientSentToBrowser.push(data),
        onMessage: (fn) => clientMsgListeners.push(fn),
        onClose: (fn) => clientCloseListeners.push(fn),
        close: (opts) => {
          browserClosed.push(opts ?? {});
        },
        connectToServer: () => serverStub
      };

      if (wsHandler) {
        void wsHandler(wsRoute);
      }

      return {
        clientSentToBrowser,
        serverReceived,
        browserClosed,
        serverClosed,
        sendFromBrowser: (data) => {
          for (const fn of clientMsgListeners) fn(data);
        },
        sendFromServer: (data) => {
          for (const fn of serverMsgListeners) fn(data);
        },
        closeFromBrowser: (code, reason) => {
          for (const fn of clientCloseListeners) fn(code, reason);
        },
        closeFromServer: (code, reason) => {
          for (const fn of serverCloseListeners) fn(code, reason);
        }
      };
    }
  };

  return target;
}

afterEach(() => {
  globalThis.fetch = origFetch;
  delete process.env.MOCK_REPLAY_SCENARIO;
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Playwright E2E Integration — HTTP, Multi-Protocol, SSE & WebSockets", () => {
  it("records and replays REST, JSON-RPC 2.0, GraphQL, SSE, and WebSocket traffic deterministically", async () => {
    const dir = makeTempDir();
    const page = createFakePlaywrightTarget();
    const onRecordSpy = vi.fn();
    const onRtRecordSpy = vi.fn();

    // 1. Record mode
    const recorder = await attachPlaywrightHarness(page, {
      mode: "record",
      ci: false,
      fixturesDir: dir,
      testFile: "e2e/checkout.spec.ts",
      testName: "completes checkout",
      include: ["https://app.test", "wss://app.test"],
      injectInitScript: true,
      onRecord: onRecordSpy,
      realtime: { onRecord: onRtRecordSpy }
    });

    try {
      expect(page.initScripts).toHaveLength(1);
      expect(page.initScripts[0]).toContain("__MOCK_REPLAY_CONFIG__");

      // REST JSON, plain text, invalid JSON, 204 null body
      const rJson = await page.dispatchHttp({
        url: "https://app.test/api/cart",
        liveResponse: {
          status: 200,
          headers: { "content-type": "application/json", "content-length": "20" },
          text: '{"items":["book"]}'
        }
      });
      expect(rJson.action).toBe("fulfill");

      await page.dispatchHttp({
        url: "https://app.test/api/text",
        liveResponse: { status: 200, headers: { "content-type": "text/plain" }, text: "ok-text" }
      });

      await page.dispatchHttp({
        url: "https://app.test/api/bad-json-live",
        liveResponse: {
          status: 200,
          headers: { "content-type": "application/problem+json" },
          text: "{bad"
        }
      });

      await page.dispatchHttp({
        url: "https://app.test/api/empty",
        method: "DELETE",
        liveResponse: { status: 204, headers: {}, text: "" }
      });

      // JSON-RPC 2.0
      await page.dispatchHttp({
        url: "https://app.test/rpc",
        method: "POST",
        headers: { "content-type": "application/json" },
        postData: JSON.stringify({ jsonrpc: "2.0", method: "priceCart", id: 1 }),
        liveResponse: {
          status: 200,
          headers: { "content-type": "application/json" },
          text: JSON.stringify({ jsonrpc: "2.0", result: { total: 42 }, id: 1 })
        }
      });

      // GraphQL
      await page.dispatchHttp({
        url: "https://app.test/graphql",
        method: "POST",
        headers: { "content-type": "application/json" },
        postData: JSON.stringify({ query: "query Cart { cart { id } }" }),
        liveResponse: {
          status: 200,
          headers: { "content-type": "application/json" },
          text: JSON.stringify({ data: { cart: { id: "c1" } } })
        }
      });

      // SSE recording via route.fetch()
      const sseRec = await page.dispatchHttp({
        url: "https://app.test/events",
        headers: { Accept: "text/event-stream" },
        liveResponse: {
          status: 200,
          headers: { "content-type": "text/event-stream" },
          text: "id: 1\ndata: ready\n\nevent: price\nid: 2\ndata: 42\n\n"
        }
      });
      expect(sseRec.action).toBe("fulfill");

      // WebSocket recording (text + binary frames + server close)
      const wsRec = page.dispatchWebSocket("wss://app.test/ws/live");
      wsRec.sendFromBrowser("hello-server");
      wsRec.sendFromBrowser(new Uint8Array([1, 2, 3]));
      wsRec.sendFromServer("hello-client");
      wsRec.sendFromServer(new Uint8Array([4, 5, 6]));
      wsRec.closeFromServer(1000, "done");
      expect(wsRec.serverReceived).toHaveLength(2);
      expect(wsRec.clientSentToBrowser).toHaveLength(2);

      // WebSocket client-close + double-close idempotency + harness close recording path
      const wsRec2 = page.dispatchWebSocket("wss://app.test/ws/client-close");
      wsRec2.closeFromBrowser();
      wsRec2.closeFromServer();
      const wsRec3 = page.dispatchWebSocket("wss://app.test/ws/detach-close");
      const activeWsHandle = recorder.getActiveConnections()[0];
      activeWsHandle.close();
      expect(wsRec3.serverClosed.length).toBeGreaterThanOrEqual(1);

      expect(onRecordSpy).toHaveBeenCalledTimes(6);
      expect(onRtRecordSpy).toHaveBeenCalled();
    } finally {
      await recorder.detach();
      await recorder.detach(); // idempotent
    }
    expect(page.routeCount).toBe(0);

    // 2. Offline strict CI replay mode
    const replayPage = createFakePlaywrightTarget();
    const replayer = await attachPlaywrightHarness(replayPage, {
      ci: true,
      fixturesDir: dir,
      testFile: "e2e/checkout.spec.ts",
      testName: "completes checkout",
      include: ["https://app.test", "wss://app.test"],
      replayDelayMs: 2
    });

    try {
      expect(replayer.getMode()).toBe("strict");

      // REST JSON, plain text, 204
      expect(replayer.isStrictMode()).toBe(true);
      const c1 = await replayPage.dispatchHttp({ url: "https://app.test/api/cart" });
      expect(c1.action).toBe("fulfill");
      expect(c1.fulfilled?.headers?.["x-mock-replay-harness"]).toBe("hit");
      expect(JSON.parse(String(c1.fulfilled?.body))).toEqual({ items: ["book"] });

      const cText = await replayPage.dispatchHttp({ url: "https://app.test/api/text" });
      expect(cText.fulfilled?.body).toBe("ok-text");

      const c204 = await replayPage.dispatchHttp({
        url: "https://app.test/api/empty",
        method: "DELETE"
      });
      expect(c204.fulfilled?.status).toBe(204);
      expect(c204.fulfilled?.body).toBe("");

      // JSON-RPC with dynamic ID synchronization
      const cRpc = await replayPage.dispatchHttp({
        url: "https://app.test/rpc",
        method: "POST",
        headers: { "content-type": "application/json" },
        postData: JSON.stringify({ jsonrpc: "2.0", method: "priceCart", id: "dynamic-77" })
      });
      expect(JSON.parse(String(cRpc.fulfilled?.body))).toEqual({
        jsonrpc: "2.0",
        result: { total: 42 },
        id: "dynamic-77"
      });

      // GraphQL with different whitespace
      const cGql = await replayPage.dispatchHttp({
        url: "https://app.test/graphql",
        method: "POST",
        headers: { "content-type": "application/json" },
        postData: JSON.stringify({ query: "query Cart {\n  cart { id }\n}" })
      });
      expect(JSON.parse(String(cGql.fulfilled?.body))).toEqual({ data: { cart: { id: "c1" } } });

      // SSE replay
      const cSse = await replayPage.dispatchHttp({
        url: "https://app.test/events",
        headers: { Accept: "text/event-stream" }
      });
      expect(cSse.action).toBe("fulfill");
      expect(String(cSse.fulfilled?.body)).toContain("data: ready");
      expect(String(cSse.fulfilled?.body)).toContain("event: price");

      // WebSocket replay (text + binary frames + close)
      const wsReplay = replayPage.dispatchWebSocket("wss://app.test/ws/live");
      await new Promise((r) => setTimeout(r, 15));
      expect(wsReplay.clientSentToBrowser[0]).toBe("hello-client");
      expect(wsReplay.clientSentToBrowser[1]).toEqual(new Uint8Array([4, 5, 6]));
      expect(wsReplay.browserClosed).toEqual([{ code: 1000, reason: "done" }]);

      // Assertions
      replayer.assertRequested("https://app.test/api/cart", { times: 1 });
      replayer.assertRequestCount({ method: "POST", url: /graphql/ }, 1);
      replayer.assertNotRequested("/never");
      replayer.assertNoMisses();
      replayer.assertNoStrictViolations();
      replayer.assertRealtimeReplayed("websocket", 1);
      replayer.assertRealtimeReplayed("sse", 1);
      replayer.verify();
      expect(replayer.formatSummary()).toContain("strict: on");
    } finally {
      await replayer.uninstall();
    }
  });

  it("enforces strict mode violations, passthrough controls, Node hybrid mode, and WebSocket syncOutgoing/close", async () => {
    const page = createFakePlaywrightTarget();
    const wsSyncSession: RealtimeSessionRecord = {
      id: "ws-sync",
      kind: "websocket",
      signature: "WS::wss://strict.test/ws/sync",
      url: "wss://strict.test/ws/sync",
      events: [
        { seq: 0, offsetMs: 0, type: "open" },
        { seq: 1, offsetMs: 0, type: "send", direction: "outgoing", data: "ping" },
        {
          seq: 2,
          offsetMs: 0,
          type: "message",
          direction: "incoming",
          dataType: "text",
          data: "pong"
        },
        {
          seq: 3,
          offsetMs: 0,
          type: "message",
          direction: "incoming",
          dataType: "binary",
          data: ""
        },
        { seq: 4, offsetMs: 0, type: "message", direction: "incoming", dataType: "text" },
        { seq: 5, offsetMs: 0, type: "close" }
      ]
    };

    const fixtures: FixtureEntry[] = [
      {
        signature: "GET::https://strict.test/api/once::null",
        recordedAt: "2026-12-23T00:00:00Z",
        sequenceIndex: 0,
        request: { method: "GET", url: "https://strict.test/api/once", headers: {}, body: null },
        response: { status: 200, headers: {}, body: "plain-no-ct" }
      },
      {
        signature: "GET::https://strict.test/api/json-no-ct::null",
        recordedAt: "2026-12-23T00:00:00Z",
        sequenceIndex: 0,
        request: {
          method: "GET",
          url: "https://strict.test/api/json-no-ct",
          headers: {},
          body: null
        },
        response: { status: 200, headers: {}, body: { noCt: true } }
      },
      {
        signature: "GET::https://strict.test/api/null-body::null",
        recordedAt: "2026-12-23T00:00:00Z",
        sequenceIndex: 0,
        request: {
          method: "GET",
          url: "https://strict.test/api/null-body",
          headers: {},
          body: null
        },
        response: { status: 0, headers: {}, body: null }
      },
      {
        signature: "GET::https://strict.test/api/bad-json::null",
        recordedAt: "2026-12-23T00:00:00Z",
        sequenceIndex: 0,
        request: {
          method: "GET",
          url: "https://strict.test/api/bad-json",
          headers: {},
          body: null
        },
        response: { status: 200, headers: { "content-type": "application/json" }, body: "{bad" }
      }
    ];

    const harness = await attachPlaywrightHarness(page, {
      mode: "strict",
      ci: false,
      include: ["https://strict.test", "wss://strict.test"],
      fixtures,
      realtimeSessions: [wsSyncSession],
      interceptNodeFetch: true,
      interceptNodeHttp: true,
      strict: { blockPassthrough: true, validateResponses: true },
      realtime: { timing: "instant", websocket: { syncOutgoing: true } }
    });

    try {
      // Blocked passthrough: HTTP, SSE, WebSocket
      expect((await page.dispatchHttp({ url: "https://external.test/a" })).action).toBe("abort");
      expect(
        (
          await page.dispatchHttp({
            url: "https://external.test/sse",
            headers: { Accept: "text/event-stream" }
          })
        ).action
      ).toBe("abort");
      const blockedWs = page.dispatchWebSocket("wss://external.test/ws");
      expect(blockedWs.browserClosed[0]?.code).toBe(1008);

      // Response mismatch (invalid JSON & status 0)
      expect((await page.dispatchHttp({ url: "https://strict.test/api/bad-json" })).action).toBe(
        "abort"
      );
      expect((await page.dispatchHttp({ url: "https://strict.test/api/null-body" })).action).toBe(
        "abort"
      );

      // Consume /api/once (plain string without content-type) and /api/json-no-ct (JSON without content-type) and empty method fallback
      const onceRes = await page.dispatchHttp({ url: "https://strict.test/api/once", method: "" });
      expect(onceRes.fulfilled?.headers?.["content-type"]).toBe("text/plain; charset=utf-8");
      const jsonNoCt = await page.dispatchHttp({ url: "https://strict.test/api/json-no-ct" });
      expect(jsonNoCt.fulfilled?.headers?.["content-type"]).toBe("application/json");

      // Missing HTTP, SSE, and WebSocket
      expect((await page.dispatchHttp({ url: "https://strict.test/api/missing" })).action).toBe(
        "abort"
      );
      expect(
        (
          await page.dispatchHttp({
            url: "https://strict.test/sse/missing",
            headers: { Accept: "text/event-stream" }
          })
        ).action
      ).toBe("abort");
      const missWs = page.dispatchWebSocket("wss://strict.test/ws/missing");
      expect(missWs.browserClosed[0]?.code).toBe(1006);

      // Strict sequence exhausted in Playwright HTTP route
      expect((await page.dispatchHttp({ url: "https://strict.test/api/once" })).action).toBe(
        "abort"
      );

      // WebSocket syncOutgoing + client close + handle.close() on replay + default close/message fields
      const syncWs = page.dispatchWebSocket("wss://strict.test/ws/sync");
      expect(syncWs.clientSentToBrowser).toEqual([]);
      const replayWsHandle = harness.getActiveConnections().find((c) => c.mode === "replay");
      syncWs.sendFromBrowser("ping");
      await new Promise((r) => setTimeout(r, 15));
      expect(syncWs.clientSentToBrowser[0]).toBe("pong");
      replayWsHandle?.close(1000, "manual");
      syncWs.closeFromBrowser();

      // Node hybrid fetch & http share the exact same engine
      await expect(fetch("https://strict.test/api/node-miss")).rejects.toThrow(
        MockReplayStrictError
      );
      const nodeHttpErr = await new Promise<Error>((resolve) => {
        http.get("http://external.test/node").on("error", resolve);
      });
      expect(nodeHttpErr).toBeInstanceOf(MockReplayStrictError);

      expect(() => harness.verify()).toThrow(MockReplayStrictError);
      harness.clearStrictViolations();
      expect(harness.getStrictViolations()).toEqual([]);
    } finally {
      await harness.detach();
    }

    // Passthrough mode, non-strict misses, excluded passthrough for HTTP/SSE/WS, and null-body replay
    const passPage = createFakePlaywrightTarget();
    const passHarness = await attachPlaywrightHarness(passPage, {
      mode: "replay",
      ci: false,
      include: ["https://ok.test", "wss://ok.test"],
      fixtures: [
        {
          signature: "GET::https://ok.test/null::null",
          recordedAt: "2026-12-23T00:00:00Z",
          request: { method: "GET", url: "https://ok.test/null", headers: {}, body: null },
          response: { status: 0, headers: {}, body: null }
        }
      ],
      realtime: { timing: "instant" }
    });

    try {
      expect((await passPage.dispatchHttp({ url: "https://other.test/a" })).action).toBe(
        "continue"
      );
      expect(
        (
          await passPage.dispatchHttp({
            url: "https://other.test/sse",
            headers: { Accept: "text/event-stream" }
          })
        ).action
      ).toBe("continue");

      // WebSocket excluded passthrough pipes bidirectionally
      const passWs = passPage.dispatchWebSocket("wss://other.test/ws");
      passWs.sendFromBrowser("c->s");
      passWs.sendFromServer("s->c");
      passWs.closeFromBrowser(1000, "bye");
      passWs.closeFromServer(1000, "bye");
      expect(passWs.serverReceived).toEqual(["c->s"]);
      expect(passWs.clientSentToBrowser).toEqual(["s->c"]);

      // Null-body status 0 replay falls back to 200 & empty body
      const nullRes = await passPage.dispatchHttp({ url: "https://ok.test/null" });
      expect(nullRes.fulfilled?.status).toBe(200);
      expect(nullRes.fulfilled?.body).toBe("");

      // Non-strict misses abort without recording strict violations
      expect((await passPage.dispatchHttp({ url: "https://ok.test/miss" })).action).toBe("abort");
      expect(
        (
          await passPage.dispatchHttp({
            url: "https://ok.test/sse-miss",
            headers: { Accept: "text/event-stream" }
          })
        ).action
      ).toBe("abort");
      const missWs2 = passPage.dispatchWebSocket("wss://ok.test/ws-miss");
      expect(missWs2.browserClosed[0]?.code).toBe(1006);
      expect(passHarness.getStrictViolations()).toEqual([]);

      // Explicit passthrough mode continues all HTTP
      passHarness.setMode("passthrough");
      expect((await passPage.dispatchHttp({ url: "https://ok.test/any" })).action).toBe("continue");
    } finally {
      await passHarness.detach();
    }
  });

  it("supports createPlaywrightFixture, createPlaywrightInitScript, validation, and all controller methods", async () => {
    // Invalid target validation
    await expect(attachPlaywrightHarness(null as unknown as PlaywrightTargetLike)).rejects.toThrow(
      MockReplayConfigError
    );

    // HTML-safe init script escaping + default minimal init script
    expect(createPlaywrightInitScript({ mode: "replay" })).toContain('"scenario":"default"');
    const initScript = createPlaywrightInitScript({
      mode: "strict",
      fixtures: [
        {
          signature: "GET::/xss::null",
          recordedAt: "",
          request: { method: "GET", url: "/xss", headers: {}, body: null },
          response: { status: 200, headers: {}, body: "</script><script>alert(1)</script>" }
        }
      ]
    });
    expect(initScript).not.toContain("</script>");
    expect(initScript).toContain("<\\/script>");

    // createPlaywrightFixture with page target + titlePath + parallelIndex + strict teardown
    const dir = makeTempDir();
    const page = createFakePlaywrightTarget();
    const pageFixture = createPlaywrightFixture({
      mode: "strict",
      ci: false,
      fixturesDir: dir,
      isolateFixtures: false,
      strict: { enabled: true },
      fixtures: [
        {
          signature: "GET::https://pw.test/ok::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "https://pw.test/ok", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { ok: true } }
        }
      ]
    });

    await pageFixture(
      { page },
      async (harness) => {
        // Exercise remaining controller methods
        harness.setScenario("default");
        expect(harness.getScenario()).toBe("default");
        expect(harness.listScenarios()).toContain("default");
        expect(harness.getFixtures()).toHaveLength(1);
        expect(harness.getFixtureSequence("GET::https://pw.test/ok::null")).toHaveLength(1);
        expect(harness.hasFixture({ method: "GET", url: "https://pw.test/ok" })).toBe(true);
        expect(harness.exportFixtures().fixtures).toHaveLength(1);
        expect(harness.getStats().hits).toBe(0);
        harness.resetStats();

        const s = harness.createSession("pw-s1");
        expect(harness.getSession("pw-s1")).toBe(s);
        expect(harness.getActiveSession().id).toBe(harness.sessionId);
        expect(harness.getActiveSessionId()).toBe(harness.sessionId);
        harness.setActiveSession("pw-s1");
        expect(harness.listSessions()).toContain("pw-s1");
        expect(harness.resetSession("pw-s1")).toBe(true);
        expect(harness.resetSequence()).toBe(true);
        expect(harness.getSessionHistory("pw-s1")).toEqual([]);
        harness.resetAllSessions();
        expect(harness.deleteSession("pw-s1")).toBe(true);

        harness.registerProtocol({ name: "pw-p", detect: () => false, buildSignature: () => "X" });
        expect(harness.listProtocols()).toContain("pw-p");
        expect(harness.detectProtocol({ method: "GET", url: "/x" }).protocol).toBe("rest");
        expect(harness.explainMiss({ method: "GET", url: "/x" }).protocol).toBe("rest");

        harness.loadRealtimeSessions([
          { id: "rt-pw", kind: "sse", signature: "SSE::/e", url: "/e", events: [] }
        ]);
        expect(harness.getRealtimeSessions()).toHaveLength(1);
        expect(harness.getActiveConnections()).toEqual([]);
        harness.setReplaySpeed(3);
        expect(harness.getRealtimeStats().activeConnections).toBe(0);
        harness.resetRealtime();
        harness.stopAllRealtime();
        harness.saveFixtures();
        expect(harness.reloadFixtures()).toHaveLength(1);
        harness.clearRealtimeSessions();
        harness.clearFixtures();
        harness.loadFixtures([
          {
            signature: "GET::https://pw.test/ok::null",
            recordedAt: "2026-12-23T00:00:00Z",
            sequenceIndex: 0,
            request: { method: "GET", url: "https://pw.test/ok", headers: {}, body: null },
            response: { status: 200, headers: {}, body: { ok: true } }
          }
        ]);

        const res = await page.dispatchHttp({ url: "https://pw.test/ok" });
        expect(res.action).toBe("fulfill");
        expect(harness.getInteractions()).toHaveLength(1);
        expect(harness.getUnusedFixtures()).toEqual([]);
        harness.assertAllFixturesUsed();
        harness.assertStrict();
        expect(harness.getSummary().stats.hits).toBe(1);
        harness.reset();
      },
      { titlePath: ["Suite", "works"], file: "e2e/a.spec.ts", parallelIndex: 1, status: "passed" }
    );
    expect(page.routeCount).toBe(0);

    // Context target + missing target error + title fallback + workerIndex + failed test skips verify
    const ctxFixture = createPlaywrightFixture({ target: "context", mode: "strict", ci: false });
    await expect(ctxFixture({}, async () => {})).rejects.toThrow(MockReplayConfigError);

    const contextTarget = createFakePlaywrightTarget({
      withWebSocket: false,
      withInitScript: false
    });
    await expect(
      ctxFixture(
        { context: contextTarget },
        async () => {
          throw new Error("e2e-assertion-failed");
        },
        { title: "fails cleanly", workerIndex: 2, status: "failed" }
      )
    ).rejects.toThrow("e2e-assertion-failed");
    expect(contextTarget.routeCount).toBe(0);

    // Non-isolated session, realtime: false, readOnly, env scenario, and no-store reload/save
    process.env.MOCK_REPLAY_SCENARIO = "e2e-env";
    const bareTarget = createFakePlaywrightTarget();
    const bare = await attachPlaywrightHarness(bareTarget, {
      ci: false,
      isolateSession: false,
      realtime: false,
      readOnly: true
    });
    expect(bare.sessionId).toBe("default");
    expect(bare.getScenario()).toBe("e2e-env");
    expect(bare.reloadFixtures()).toEqual([]);
    bare.saveFixtures();
    await bare.detach();

    // Explicit strict: true, sessionId, scenario, SSE default event fields, delayed detach timer cleanup, and pinned fixture options
    const extraTarget = createFakePlaywrightTarget();
    const extra = await attachPlaywrightHarness(extraTarget, {
      env: {},
      strict: true,
      sessionId: "pw-custom-s",
      scenario: "pw-custom-scen",
      replayDelayMs: 500,
      fixtures: [
        {
          signature: "GET::https://slow.test/a::null",
          recordedAt: "",
          scenario: "pw-custom-scen",
          request: { method: "GET", url: "https://slow.test/a", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { slow: true } }
        }
      ],
      realtimeSessions: [
        {
          id: "sse-min",
          kind: "sse",
          signature: "SSE::https://slow.test/sse",
          url: "https://slow.test/sse",
          scenario: "pw-custom-scen",
          events: [{ type: "message" }]
        }
      ]
    });
    const minSse = await extraTarget.dispatchHttp({
      url: "https://slow.test/sse",
      headers: { Accept: "text/event-stream" }
    });
    expect(minSse.action).toBe("fulfill");
    // Fire slow request and detach immediately while timer is active
    void extraTarget.dispatchHttp({ url: "https://slow.test/a" });
    await extra.detach();

    const statefulTarget = createFakePlaywrightTarget();
    const statefulPw = await attachPlaywrightHarness(statefulTarget, {
      ci: false,
      stateful: { defaultSessionId: "pw-st-s", scenario: "pw-st-scen" }
    });
    expect(statefulPw.sessionId).toBe("pw-st-s");
    await statefulPw.detach();

    const pinnedFixture = createPlaywrightFixture({
      ci: false,
      testName: "pinned-pw",
      testFile: "pinned.spec.ts",
      workerId: 9
    });
    const pinnedTarget = createFakePlaywrightTarget();
    await pinnedFixture({ page: pinnedTarget }, async (h) => {
      expect(h.sessionId).toContain("pinned-pw-w9");
    });

    // Fixture with no testInfo and no pinned testName/testFile/workerId
    const minimalFixture = createPlaywrightFixture({ ci: false });
    const minimalTarget = createFakePlaywrightTarget();
    await minimalFixture({ page: minimalTarget }, async (h) => {
      expect(h.getMode()).toBe("replay");
    });

    // Explicit realtime speed option branch + websocket close handle on record
    const rtSpeedTarget = createFakePlaywrightTarget();
    const rtSpeed = await attachPlaywrightHarness(rtSpeedTarget, {
      mode: "record",
      ci: false,
      realtime: { speed: 5 }
    });
    const openWs = rtSpeedTarget.dispatchWebSocket("wss://speed.test/ws");
    await rtSpeed.detach();
    expect(openWs.serverClosed.length).toBeGreaterThanOrEqual(1);
  });
});
