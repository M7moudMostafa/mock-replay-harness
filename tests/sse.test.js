// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REDACTED_PLACEHOLDER,
  installHarness,
  installSSEHarness
} from "../src/browser/index.js";

const OriginalEventSource = window.EventSource;

afterEach(() => {
  window.EventSource = OriginalEventSource;
  vi.restoreAllMocks();
});

function createFakeNativeEventSource(streamBehavior) {
  const createdSpy = vi.fn();

  class FakeEventSource extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;

    CONNECTING = 0;
    OPEN = 1;
    CLOSED = 2;

    constructor(url, init = {}) {
      super();
      this.url = String(url);
      this.withCredentials = Boolean(init?.withCredentials);
      this.readyState = FakeEventSource.CONNECTING;
      createdSpy({ url: this.url, init });

      setTimeout(() => {
        if (this.readyState === FakeEventSource.CLOSED) return;
        this.readyState = FakeEventSource.OPEN;
        this.dispatchEvent(new Event("open"));
        streamBehavior?.(this);
      }, 2);
    }

    emitEvent(type, data, lastEventId = "") {
      if (this.readyState === FakeEventSource.CLOSED) return;
      this.dispatchEvent(new MessageEvent(type, { data, lastEventId }));
    }

    emitReconnectSequence() {
      if (this.readyState === FakeEventSource.CLOSED) return;
      this.readyState = FakeEventSource.CONNECTING;
      this.dispatchEvent(new Event("error"));
      setTimeout(() => {
        if (this.readyState === FakeEventSource.CLOSED) return;
        this.readyState = FakeEventSource.OPEN;
        this.dispatchEvent(new Event("open"));
      }, 5);
    }

    close() {
      this.readyState = FakeEventSource.CLOSED;
    }
  }

  return { FakeEventSource, createdSpy };
}

describe("Server-Sent Events (EventSource) Interceptor (v4.0.0)", () => {
  it("records named & unnamed SSE events, IDs, reconnection, and replays deterministically offline", async () => {
    const recorded = [];
    const { FakeEventSource, createdSpy } = createFakeNativeEventSource((es) => {
      setTimeout(() => es.emitEvent("message", JSON.stringify({ step: 1, apiKey: "sse-secret-1" }), "1"), 3);
      setTimeout(() => es.emitEvent("stock-tick", JSON.stringify({ symbol: "ACME", price: 101 }), "2"), 6);
      setTimeout(() => es.emitReconnectSequence(), 9);
      setTimeout(() => es.emitEvent("stock-tick", JSON.stringify({ symbol: "ACME", price: 105 }), "3"), 20);
    });

    window.EventSource = FakeEventSource;

    const uninstallRecord = installSSEHarness({
      mode: "record",
      realtime: {
        onRecord: (session) => recorded.push(session)
      }
    });

    try {
      const liveLog = [];
      await new Promise((resolve) => {
        const es = new EventSource("http://localhost:3000/api/events?api_key=sse-query-secret");
        es.onopen = () => liveLog.push({ type: "open" });
        es.onerror = () => liveLog.push({ type: "error" });
        es.onmessage = (ev) => liveLog.push({ type: "message", data: ev.data, id: ev.lastEventId });
        es.addEventListener("stock-tick", (ev) => {
          liveLog.push({ type: "stock-tick", data: ev.data, id: ev.lastEventId });
          if (ev.lastEventId === "3") {
            es.close();
            resolve();
          }
        });
      });

      expect(liveLog.map((x) => x.type)).toEqual([
        "open",
        "message",
        "stock-tick",
        "error",
        "open",
        "stock-tick"
      ]);
    } finally {
      uninstallRecord();
    }

    expect(createdSpy).toHaveBeenCalledTimes(1);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].kind).toBe("sse");
    expect(recorded[0].metadata.reconnectCount).toBe(1);
    expect(JSON.stringify(recorded[0])).not.toContain("sse-secret-1");
    expect(JSON.stringify(recorded[0])).not.toContain("sse-query-secret");
    expect(JSON.stringify(recorded[0])).toContain(REDACTED_PLACEHOLDER);

    // Go offline — real EventSource MUST NEVER be constructed
    const offlineSpy = vi.fn(() => {
      throw new Error("Offline — real EventSource must never be called!");
    });
    window.EventSource = offlineSpy;

    const uninstallReplay = installSSEHarness({
      mode: "replay",
      realtimeSessions: recorded,
      realtime: { timing: "instant" }
    });

    try {
      const replayLog = [];
      let unnamedCount = 0;

      await new Promise((resolve) => {
        const es = new EventSource("http://localhost:3000/api/events?api_key=different-secret");
        es.onopen = () => replayLog.push({ type: "open", readyState: es.readyState });
        es.onerror = () => replayLog.push({ type: "error", readyState: es.readyState });
        es.onmessage = (ev) => {
          unnamedCount += 1;
          replayLog.push({ type: "message", data: JSON.parse(ev.data), id: ev.lastEventId });
        };
        es.addEventListener("stock-tick", (ev) => {
          replayLog.push({ type: "stock-tick", data: JSON.parse(ev.data), id: ev.lastEventId });
          if (ev.lastEventId === "3") {
            resolve();
          }
        });
      });

      expect(offlineSpy).toHaveBeenCalledTimes(0);
      // Named events must NOT trigger `onmessage`
      expect(unnamedCount).toBe(1);
      expect(replayLog).toEqual([
        { type: "open", readyState: 1 },
        { type: "message", data: { step: 1, apiKey: REDACTED_PLACEHOLDER }, id: "1" },
        { type: "stock-tick", data: { symbol: "ACME", price: 101 }, id: "2" },
        { type: "error", readyState: 0 },
        { type: "open", readyState: 1 },
        { type: "stock-tick", data: { symbol: "ACME", price: 105 }, id: "3" }
      ]);
    } finally {
      uninstallReplay();
    }
  });

  it("supports multiple simultaneous streams, long-running cleanup, miss handling, and passthrough", async () => {
    const { FakeEventSource, createdSpy } = createFakeNativeEventSource();
    window.EventSource = FakeEventSource;

    const pass = installHarness({ mode: "passthrough" });
    try {
      const es = new EventSource("http://localhost:3000/live-sse");
      expect(es).toBeInstanceOf(FakeEventSource);
      expect(createdSpy).toHaveBeenCalledTimes(1);
      es.close();
    } finally {
      pass.uninstall();
    }

    const offlineSpy = vi.fn(() => {
      throw new Error("Offline");
    });
    window.EventSource = offlineSpy;

    const harness = installHarness({
      mode: "replay",
      realtimeSessions: [
        {
          id: "sse-a",
          kind: "sse",
          signature: "SSE::http://localhost:3000/stream/a",
          url: "http://localhost:3000/stream/a",
          events: [
            { seq: 0, type: "open", offsetMs: 0 },
            { seq: 1, type: "event", eventType: "message", lastEventId: "a1", data: "hello-a", offsetMs: 5 },
            { seq: 2, type: "event", eventType: "message", lastEventId: "a2", data: "late-a", offsetMs: 30000 }
          ]
        },
        {
          id: "sse-b",
          kind: "sse",
          signature: "SSE::http://localhost:3000/stream/b",
          url: "http://localhost:3000/stream/b",
          events: [
            { seq: 0, type: "open", offsetMs: 0 },
            { seq: 1, type: "event", eventType: "ping", lastEventId: "b1", data: "pong-b", offsetMs: 5 }
          ]
        }
      ],
      realtime: { timing: "realtime", speed: 1 }
    });

    try {
      // Unrecorded SSE stream fires error and closes
      const missed = await new Promise((resolve) => {
        const es = new EventSource("http://localhost:3000/stream/missing");
        es.onerror = () => resolve(es.readyState);
      });
      expect(missed).toBe(2);

      // Simultaneous streams A and B
      const gotA = [];
      const gotB = [];
      let esA;

      await Promise.all([
        new Promise((resolve) => {
          esA = new EventSource("http://localhost:3000/stream/a");
          esA.onmessage = (ev) => {
            gotA.push(ev.data);
            esA.close(); // Close long-running stream immediately after first message!
            resolve();
          };
        }),
        new Promise((resolve) => {
          const esB = new EventSource("http://localhost:3000/stream/b");
          esB.addEventListener("ping", (ev) => {
            gotB.push(ev.data);
            resolve();
          });
        })
      ]);

      expect(gotA).toEqual(["hello-a"]);
      expect(gotB).toEqual(["pong-b"]);
      expect(esA.readyState).toBe(2);
      expect(harness.getActiveConnections()).toHaveLength(0);
      expect(offlineSpy).toHaveBeenCalledTimes(0);
    } finally {
      harness.uninstall();
    }
  });
});
