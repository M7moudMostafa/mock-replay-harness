import { describe, expect, it, vi } from "vitest";
import {
  MockReplayEngine,
  RealtimeScheduler,
  RealtimeSessionManager,
  buildRealtimeSignature,
  createSSEParser,
  decodeBase64ToBytes,
  deserializeWebSocketPayload,
  encodeBytesToBase64,
  formatSSEEvent,
  isBinaryPayload,
  serializeWebSocketPayload,
  type RealtimeConnectionHandle,
  type RealtimeEvent,
  type RealtimeSessionRecord
} from "../src/core/index.js";

describe("Binary Codec Edge Cases (binary.ts)", () => {
  it("covers empty/padding base64, isBinaryPayload, text/ArrayBuffer/Blob/other serialization, and deserialization", async () => {
    expect(decodeBase64ToBytes("")).toEqual(new Uint8Array(0));
    expect(encodeBytesToBase64(new Uint8Array([65]))).toBe("QQ==");
    expect(encodeBytesToBase64(new Uint8Array([65, 66]))).toBe("QUI=");
    expect(Array.from(decodeBase64ToBytes("QQ=="))).toEqual([65]);
    expect(Array.from(decodeBase64ToBytes("QUI="))).toEqual([65, 66]);
    expect(Array.from(decodeBase64ToBytes("QQ"))).toEqual([65]);

    expect(isBinaryPayload(new ArrayBuffer(2))).toBe(true);
    expect(isBinaryPayload(new Uint8Array([1]))).toBe(true);
    expect(isBinaryPayload(new Blob(["hi"]))).toBe(true);
    expect(isBinaryPayload("text")).toBe(false);
    expect(isBinaryPayload(123)).toBe(false);

    expect(await serializeWebSocketPayload("hello")).toEqual({ dataType: "text", data: "hello" });
    expect(await serializeWebSocketPayload(new Uint8Array([1, 2]).buffer)).toEqual({
      dataType: "binary",
      encoding: "base64",
      byteLength: 2,
      data: "AQI="
    });
    expect(await serializeWebSocketPayload(new Blob([new Uint8Array([3])]))).toEqual({
      dataType: "binary",
      encoding: "base64",
      byteLength: 1,
      data: "Aw=="
    });
    expect(await serializeWebSocketPayload(42)).toEqual({ dataType: "text", data: "42" });
    expect(await serializeWebSocketPayload({ ok: true })).toEqual({
      dataType: "text",
      data: '{"ok":true}'
    });
    expect(await serializeWebSocketPayload(null)).toEqual({ dataType: "text", data: "" });

    expect(deserializeWebSocketPayload(null)).toBe("");
    expect(deserializeWebSocketPayload({ dataType: "text", data: "abc" })).toBe("abc");
    expect(deserializeWebSocketPayload({ dataType: "text" })).toBe("");
    expect(
      new Uint8Array(
        deserializeWebSocketPayload({ dataType: "binary" }, "arraybuffer") as ArrayBuffer
      )
    ).toEqual(new Uint8Array(0));
    const blobNoMime = deserializeWebSocketPayload(
      { dataType: "binary", data: "AQ==" },
      "blob"
    ) as Blob;
    expect(blobNoMime).toBeInstanceOf(Blob);
    expect(blobNoMime.type).toBe("");
  });
});

describe("SSE Parser & Formatter Edge Cases (sse-parser.ts)", () => {
  it("handles empty chunks, flush with trailing CR, field without colon, standalone CR, getters, reset, and defaults", () => {
    const events: unknown[] = [];
    const parser = createSSEParser((e) => events.push(e));

    parser.feed("");
    // Standalone \r line endings, field without colon, event without data (ignored on blank line), invalid retry
    parser.feed("event: ignored\r\runknownfield\rretry: nope\rdata: a\r\r\n");
    expect(events).toEqual([{ type: "message", data: "a", lastEventId: "" }]);

    // Trailing \r split across chunks, then flush with pending buffer ending in \r
    parser.feed("id: 7\rdata: part1\r");
    parser.feed("\n\n");
    expect(parser.getLastEventId()).toBe("7");
    expect(parser.getRetry()).toBeUndefined();

    parser.feed("retry: 500\ndata: flushed\r");
    parser.flush();
    expect(parser.getRetry()).toBe(500);
    expect(events).toHaveLength(3);

    // Flush when empty is safe no-op
    parser.flush();
    parser.reset();
    expect(parser.getLastEventId()).toBe("");
    expect(parser.getRetry()).toBeUndefined();

    // Parser without callback
    const noCb = createSSEParser();
    noCb.feed("data: x\n\n");

    // formatSSEEvent defaults & object data serialization
    expect(formatSSEEvent()).toBe("data: \n\n");
    expect(formatSSEEvent({ type: "message", lastEventId: "1", data: "hi" })).toBe(
      "id: 1\ndata: hi\n\n"
    );
    expect(formatSSEEvent({ data: { tick: 1 } })).toBe('data: {"tick":1}\n\n');
  });
});

describe("RealtimeScheduler Complete Coverage (scheduler.ts)", () => {
  it("covers default options, maxDelayMs, pause/resume, notifyOutgoing buffering, step, advanceBy, setSpeed, and stop", async () => {
    // Non-array & default options
    const emptySched = new RealtimeScheduler(null as unknown as RealtimeEvent[]);
    emptySched.start();
    expect(emptySched.getState().status).toBe("completed");
    // Starting an already completed scheduler is a no-op
    emptySched.start();

    // Events without seq/offsetMs + custom isOutgoingEvent + maxDelayMs + trailing outgoing event
    const dispatched: RealtimeEvent[] = [];
    const sched = new RealtimeScheduler(
      [
        { type: "open" },
        { type: "send", direction: "outgoing", offsetMs: 10 },
        { type: "message", offsetMs: 10000, data: "capped" },
        { type: "send", direction: "outgoing", offsetMs: 10010 }
      ],
      {
        timing: "realtime",
        speed: 0,
        maxDelayMs: 5,
        onEvent: (ev) => dispatched.push(ev)
      }
    );
    await new Promise<void>((resolve) => {
      const s2 = new RealtimeScheduler(
        [
          { type: "open" },
          { type: "send", direction: "outgoing", offsetMs: 10 },
          { type: "message", offsetMs: 10000, data: "capped" },
          { type: "send", direction: "outgoing", offsetMs: 10010 }
        ],
        {
          timing: "realtime",
          maxDelayMs: 5,
          isOutgoingEvent: (ev) => ev.type === "send",
          onEvent: (ev) => dispatched.push(ev),
          onComplete: resolve
        }
      );
      s2.start();
      // Double start while running is no-op
      s2.start();
    });
    expect(dispatched.map((e) => e.type)).toEqual(["open", "message"]);
    sched.stop();

    // Default onEvent no-op
    const noCbSched = new RealtimeScheduler([{ seq: 0, type: "open", offsetMs: 0 }], {
      timing: "instant"
    });
    noCbSched.step();
    expect(noCbSched.getState().status).toBe("completed");

    // pause (not running -> no-op), resume (not paused -> no-op), pause/resume while running
    const prEvents: string[] = [];
    const prSched = new RealtimeScheduler(
      [
        { seq: 0, type: "open", offsetMs: 0 },
        { seq: 1, type: "message", offsetMs: 50, data: "m1" }
      ],
      {
        timing: "realtime",
        speed: 1,
        onEvent: (ev) => prEvents.push(ev.data || ev.type)
      }
    );
    prSched.pause(); // idle -> no-op
    prSched.resume(); // idle -> no-op
    prSched.start();
    prSched.pause();
    expect(prSched.getState().status).toBe("paused");
    prSched.resume();
    expect(prSched.getState().status).toBe("running");
    // step while running dispatches and schedules next
    prSched.step();
    // setSpeed while running (instant, realtime=1, accelerated=5, invalid ignored)
    prSched.setSpeed(1);
    prSched.setSpeed(5);
    prSched.setSpeed(0);
    prSched.setSpeed(-1);
    prSched.stop();

    // syncOutgoing buffering before waiting, notifyOutgoing when disabled, step skipping outgoing & reaching end
    const noSync = new RealtimeScheduler([{ seq: 0, type: "send", offsetMs: 0 }], {
      syncOutgoing: false
    });
    noSync.notifyOutgoing(); // disabled -> no-op
    expect(noSync.step()).toBeNull(); // skips outgoing -> completes
    expect(noSync.step()).toBeNull(); // already completed

    const syncBuf = new RealtimeScheduler(
      [
        { seq: 0, type: "send", offsetMs: 5 },
        { seq: 1, type: "message", offsetMs: 10, data: "after-buf" },
        { seq: 2, type: "send", offsetMs: 15 },
        { seq: 3, type: "message", offsetMs: 500, data: "later" }
      ],
      {
        syncOutgoing: true,
        timing: "realtime",
        speed: 1
      }
    );
    // Pre-buffer outgoing while idle -> consumed in _scheduleNext
    syncBuf.notifyOutgoing();
    syncBuf.start();
    syncBuf.stop();
    // notifyOutgoing while stopped does nothing
    syncBuf.notifyOutgoing();

    // advanceBy edge cases: negative ms, stopped/completed, non-sync outgoing skip, sync buffered outgoing,
    // stop inside onEvent, running scheduleNext after advanceBy, instant mode advanceBy
    const advSched = new RealtimeScheduler(
      [
        { seq: 0, type: "send", offsetMs: 0 },
        { seq: 1, type: "message", offsetMs: 10, data: "a" },
        { seq: 2, type: "message", offsetMs: 1000, data: "b" }
      ],
      { timing: "realtime", speed: 1, syncOutgoing: false }
    );
    expect(advSched.advanceBy(-5)).toEqual([]);
    advSched.start();
    const got1 = advSched.advanceBy(50);
    expect(got1.map((e) => e.data)).toEqual(["a"]);
    advSched.stop();
    expect(advSched.advanceBy(1000)).toEqual([]);

    // advanceBy with syncOutgoing buffered + stop inside callback
    const advSync = new RealtimeScheduler(
      [
        { seq: 0, type: "send", offsetMs: 0 },
        { seq: 1, type: "message", offsetMs: 10, data: "stop-here" },
        { seq: 2, type: "message", offsetMs: 20, data: "never" }
      ],
      {
        syncOutgoing: true,
        timing: "instant",
        onEvent: () => advSync.stop()
      }
    );
    advSync.notifyOutgoing();
    const stoppedAdv = advSync.advanceBy(100);
    expect(stoppedAdv).toHaveLength(1);

    // advanceBy in instant mode while running with remaining events after stop/complete check
    const instAdv = new RealtimeScheduler(
      [{ seq: 0, type: "message", offsetMs: 100, data: "i1" }],
      { timing: "instant" }
    );
    expect(instAdv.advanceBy(0)).toHaveLength(1);
    expect(instAdv.getState().status).toBe("completed");

    // reset clears active timers
    const resetSched = new RealtimeScheduler(
      [{ seq: 0, type: "message", offsetMs: 10000, data: "x" }],
      { timing: "realtime" }
    );
    resetSched.start();
    expect(resetSched.getState().activeTimers).toBe(1);
    resetSched.reset();
    expect(resetSched.getState().activeTimers).toBe(0);
  });
});

describe("RealtimeSessionManager Complete Coverage (manager.ts)", () => {
  it("covers signature building, interception filters, session/scenario isolation, cycle/repeat-last, updates, speed, and cleanup", async () => {
    expect(buildRealtimeSignature("ws", "ws://localhost:8080/a", { protocols: ["b", "a"] })).toBe(
      'WS::ws://localhost:8080/a::["a","b"]'
    );
    expect(buildRealtimeSignature("eventsource", "/sse")).toBe("SSE::/sse");
    expect(buildRealtimeSignature("custom", "/c")).toBe("CUSTOM::/c");

    const onReplay = vi.fn();
    const onMiss = vi.fn();
    const onRecord = vi.fn();
    const engine = new MockReplayEngine({
      mode: "replay",
      sanitization: { enabled: false },
      sequencing: { enabled: true, onExhausted: "cycle" },
      realtime: {
        enabled: true,
        websocket: { excludeProtocols: ["vite-hmr"], include: ["/ws"] },
        sse: { enabled: true, include: ["/sse"] },
        onReplay,
        onMiss,
        onRecord
      }
    });

    const mgr = engine.realtime;

    // shouldIntercept checks
    expect(mgr.shouldIntercept("websocket", "ws://localhost:8080/ws", ["vite-hmr"])).toBe(false);
    expect(mgr.shouldIntercept("websocket", "ws://localhost:8080/ws", ["chat"])).toBe(true);
    expect(mgr.shouldIntercept("sse", "http://localhost:8080/sse")).toBe(true);
    mgr.config.websocket.enabled = false;
    expect(mgr.shouldIntercept("websocket", "ws://localhost:8080/ws")).toBe(false);
    mgr.config.websocket.enabled = true;
    mgr.config.enabled = false;
    expect(mgr.shouldIntercept("sse", "http://localhost:8080/sse")).toBe(false);
    mgr.config.enabled = true;

    // loadSessions with null, object wrapper, invalid entry, id-based upsert, no-id push, sequenceIndex upsert
    mgr.loadSessions(null);
    mgr.loadSessions({
      realtimeSessions: [
        { id: "id-1", kind: "websocket", signature: "WS::/ws", url: "/ws", events: [] },
        {
          id: "id-1",
          kind: "websocket",
          signature: "WS::/ws",
          url: "/ws",
          recordedAt: "2026-01-02",
          events: []
        },
        {
          id: "id-2",
          kind: "websocket",
          signature: "WS::/ws",
          url: "/ws",
          recordedAt: "2026-01-01",
          events: []
        },
        { id: "", kind: "websocket", signature: "WS::/ws", url: "/ws", events: [] },
        null as unknown as RealtimeSessionRecord
      ]
    });
    expect(mgr.getSessions({ kind: "websocket", sessionId: null })).toHaveLength(3);
    expect(mgr.getSessions({ kind: "sse" })).toHaveLength(0);
    expect(mgr.getSessions({ sessionId: "other" })).toHaveLength(0);

    // Subprotocol fallback to URL-only signature + cycling + repeat-last
    const m1 = mgr.findMatch("websocket", "/ws", { protocols: ["v1"] });
    expect(m1.session).not.toBeNull();
    expect(onReplay).toHaveBeenCalledTimes(1);
    mgr.findMatch("websocket", "/ws");
    mgr.findMatch("websocket", "/ws");
    // 4th call cycles back to index 0
    expect(mgr.findMatch("websocket", "/ws").sequenceIndex).toBe(0);

    // Switch to repeat-last
    mgr.sequencingConfig.onExhausted = "repeat-last";
    expect(mgr.findMatch("websocket", "/ws").sequenceIndex).toBe(2);

    // Miss triggers onMiss
    expect(mgr.findMatch("sse", "/missing").session).toBeNull();
    expect(onMiss).toHaveBeenCalledTimes(1);

    // Record new session, update existing id, non-default session & scenario, sequencing disabled
    const rec1 = await mgr.recordSession({
      id: "rec-1",
      kind: "sse",
      url: "/sse",
      sessionId: "custom-sess",
      scenario: "error",
      events: [{ seq: 0, type: "open", offsetMs: 0 }]
    });
    expect(rec1.sessionId).toBe("custom-sess");
    expect(rec1.scenario).toBe("error");
    // Update existing id (preserves sequenceIndex & doesn't double-increment recorded stats)
    await mgr.recordSession({
      id: "rec-1",
      kind: "sse",
      url: "/sse",
      sessionId: "custom-sess",
      scenario: "error"
    });
    expect(mgr.getStats().sseRecorded).toBe(1);

    // Find match with custom session + scenario
    expect(
      mgr.findMatch("sse", "/sse", { sessionId: "custom-sess", scenario: "error" }).session?.id
    ).toBe("rec-1");
    // Fallback to default when requested scenario doesn't exist
    expect(
      mgr.findMatch("websocket", "/ws", { sessionId: "unknown-sess", scenario: "missing" }).session
    ).not.toBeNull();

    // Record with explicit sequenceIndex & with sequencing disabled
    await mgr.recordSession({
      kind: "websocket",
      url: "/ws2",
      sequenceIndex: 2,
      durationMs: 15,
      events: []
    });
    mgr.sequencingConfig.enabled = false;
    await mgr.recordSession({ kind: "websocket", url: "/ws2", events: [] });
    mgr.sequencingConfig.enabled = true;

    // Active connection tracking, setReplaySpeed propagating to scheduler, stopAll error tolerance, reset & stats
    const sched = new RealtimeScheduler([], { timing: "realtime" });
    const throwingHandle: RealtimeConnectionHandle = {
      kind: "websocket",
      url: "/ws",
      mode: "replay",
      scheduler: sched,
      stop: () => {
        throw new Error("already closed");
      },
      close: () => {}
    };
    mgr.registerConnection(throwingHandle);
    mgr.setReplaySpeed(0);
    expect(mgr.config.timing).toBe("instant");
    mgr.setReplaySpeed(1);
    expect(mgr.config.timing).toBe("realtime");
    mgr.setReplaySpeed(4);
    expect(mgr.config.timing).toBe("accelerated");
    mgr.setReplaySpeed(-5); // ignored

    mgr.reset();
    expect(mgr.getActiveConnections()).toHaveLength(0);
    mgr.resetStats();
    expect(mgr.getStats().wsRecorded).toBe(0);

    // Direct manager without sanitizer (computeSignature without sanitizer)
    const bareMgr = new RealtimeSessionManager({
      realtimeConfig: engine.realtimeConfig,
      matchingConfig: engine.matchingConfig,
      sequencingConfig: engine.sequencingConfig,
      statefulConfig: { ...engine.statefulConfig, isolateSessions: false },
      getMode: () => "replay",
      getActiveSessionId: () => "default",
      getActiveScenario: () => "default"
    });
    expect(bareMgr.computeSignature("websocket", "ws://localhost/a")).toBe("WS::ws://localhost/a");
    bareMgr.loadSessions({} as unknown as RealtimeSessionRecord[]);
    bareMgr.clearSessions();

    // Extra coverage for binary.ts, sse-parser.ts, manager.ts, and scheduler.ts edge cases
    expect(decodeBase64ToBytes("A")).toEqual(new Uint8Array(0));

    const plainFlushEvents: unknown[] = [];
    const plainParser = createSSEParser((e) => plainFlushEvents.push(e));
    plainParser.feed("data: no-trailing-cr");
    plainParser.flush();
    expect(plainFlushEvents).toEqual([
      { type: "message", data: "no-trailing-cr", lastEventId: "" }
    ]);

    expect(buildRealtimeSignature("", "/raw")).toBe("::/raw");

    // Per-transport include override, isolated sessions default fallback, empty scenario, and updating session with no sequenceIndex
    const scopedEngine = new MockReplayEngine({
      mode: "replay",
      stateful: { enabled: true, isolateSessions: true },
      realtime: { websocket: { include: ["/ws-only"], exclude: ["/ws-only/skip"] } }
    });
    expect(scopedEngine.realtime.shouldIntercept("websocket", "/ws-only")).toBe(true);
    expect(scopedEngine.realtime.shouldIntercept("websocket", "/ws-only/skip")).toBe(false);
    expect(scopedEngine.realtime.shouldIntercept("websocket", "/other")).toBe(false);

    scopedEngine.realtime.loadSessions([
      {
        id: "no-seq",
        kind: "sse",
        signature: "SSE::/ns",
        url: "/ns",
        sessionId: "default",
        scenario: "default",
        events: []
      },
      {
        id: "ws-default",
        kind: "websocket",
        signature: "WS::/ws-only",
        url: "/ws-only",
        sessionId: "default",
        scenario: "default",
        events: []
      }
    ]);
    await scopedEngine.realtime.recordSession({
      id: "no-seq",
      kind: "sse",
      url: "/ns",
      events: []
    });
    expect(
      scopedEngine.realtime.findMatch("websocket", "/ws-only", {
        sessionId: "other-session",
        scenario: ""
      }).session?.id
    ).toBe("ws-default");

    // Scheduler: equal seq & missing seq sorting with missing offsetMs, skipping outgoing when syncOutgoing:false,
    // pre-buffered notifyOutgoing in start() & advanceBy(), resume() with null remaining delay,
    // notifyOutgoing() when stopped, instant advanceBy(), and running advanceBy() re-schedule
    const tieEvents: RealtimeEvent[] = [];
    const tieSched = new RealtimeScheduler(
      [
        { type: "message", offsetMs: 10, data: "b" },
        { type: "message", data: "a" },
        { seq: 1, type: "message", data: "c" },
        { seq: 1, type: "message", offsetMs: 10, data: "d" }
      ],
      { timing: "realtime", onEvent: (e) => tieEvents.push(e) }
    );
    expect(tieSched.advanceBy(20)).toHaveLength(4);
    expect(tieEvents.map((e) => e.data)).toEqual(["c", "d", "a", "b"]);

    // Skipping leading outgoing events when syncOutgoing: false in both start() and advanceBy()
    const skipStartEvents: RealtimeEvent[] = [];
    const skipStart = new RealtimeScheduler(
      [
        { seq: 0, type: "send", direction: "outgoing", data: "skip-me" },
        { seq: 1, type: "message", offsetMs: 0, data: "delivered" }
      ],
      { timing: "instant", syncOutgoing: false, onEvent: (e) => skipStartEvents.push(e) }
    );
    skipStart.start();
    await new Promise((r) => setTimeout(r, 15));
    expect(skipStartEvents.map((e) => e.data)).toEqual(["delivered"]);

    const skipAdv = new RealtimeScheduler(
      [
        { seq: 0, type: "send", direction: "outgoing", data: "skip-me" },
        { seq: 1, type: "message", offsetMs: 5, data: "adv-delivered" }
      ],
      { timing: "instant", syncOutgoing: false }
    );
    expect(skipAdv.advanceBy(10).map((e) => e.data)).toEqual(["adv-delivered"]);

    // Pre-buffered outgoing consumed during start()
    const syncPreEvents: RealtimeEvent[] = [];
    const syncPre = new RealtimeScheduler(
      [
        { seq: 0, type: "send", direction: "outgoing", data: "hi" },
        { seq: 1, type: "message", offsetMs: 0, data: "reply" }
      ],
      { timing: "instant", syncOutgoing: true, onEvent: (e) => syncPreEvents.push(e) }
    );
    syncPre.notifyOutgoing();
    syncPre.start();
    await new Promise((r) => setTimeout(r, 15));
    expect(syncPreEvents).toHaveLength(1);
    syncPre.notifyOutgoing(); // already completed -> ignored

    // start() pausing in waiting-outgoing state until notifyOutgoing() releases it
    const syncGateEvents: RealtimeEvent[] = [];
    const syncGate = new RealtimeScheduler(
      [
        { seq: 0, type: "send", direction: "outgoing", data: "gate" },
        { seq: 1, type: "message", offsetMs: 0, data: "released" }
      ],
      { timing: "instant", syncOutgoing: true, onEvent: (e) => syncGateEvents.push(e) }
    );
    syncGate.start();
    expect(syncGate.getState().status).toBe("waiting-outgoing");
    syncGate.notifyOutgoing();
    await new Promise((r) => setTimeout(r, 15));
    expect(syncGateEvents.map((e) => e.data)).toEqual(["released"]);

    // Pre-buffered outgoing consumed during advanceBy()
    const syncAdv = new RealtimeScheduler(
      [
        { seq: 0, type: "send", direction: "outgoing" },
        { seq: 1, type: "message", offsetMs: 10, data: "ok" }
      ],
      { timing: "realtime", syncOutgoing: true }
    );
    syncAdv.notifyOutgoing();
    expect(syncAdv.advanceBy(20)).toHaveLength(1);

    // Pause while running with no active timer (inside onEvent) then resume (remainingDelayMs === null)
    const pauseResumeEvents: RealtimeEvent[] = [];
    const prSched = new RealtimeScheduler(
      [
        { seq: 0, type: "message", offsetMs: 0, data: "first" },
        { seq: 1, type: "message", offsetMs: 5, data: "second" }
      ],
      {
        timing: "realtime",
        onEvent: (e) => {
          pauseResumeEvents.push(e);
          if (e.data === "first") {
            prSched.pause();
          }
        }
      }
    );
    prSched.start();
    await new Promise((r) => setTimeout(r, 20));
    expect(prSched.getState().status).toBe("paused");
    prSched.resume();
    await new Promise((r) => setTimeout(r, 25));
    expect(pauseResumeEvents).toHaveLength(2);

    // Running advanceBy() with a future event still remaining re-schedules timer
    const futureSched = new RealtimeScheduler(
      [
        { seq: 0, type: "message", offsetMs: 10, data: "now" },
        { seq: 1, type: "message", offsetMs: 200, data: "later" }
      ],
      { timing: "realtime" }
    );
    futureSched.start();
    expect(futureSched.advanceBy(50)).toHaveLength(1);
    expect(futureSched.getState().activeTimers).toBe(1);
    futureSched.stop();
    expect(futureSched.getState().activeTimers).toBe(0);
  });
});
