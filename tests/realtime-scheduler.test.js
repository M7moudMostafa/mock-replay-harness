import { describe, expect, it } from "vitest";
import {
  RealtimeScheduler,
  createSSEParser,
  decodeBase64ToBytes,
  deserializeWebSocketPayload,
  encodeBytesToBase64,
  formatSSEEvent,
  serializeWebSocketPayload
} from "../src/core/realtime/index.js";

describe("Real-Time Binary Codec, SSE Parser & Time-Aware Scheduler (v4.0.0)", () => {
  it("round-trips binary payloads (Uint8Array, sliced view, ArrayBuffer, Blob) cleanly via base64", async () => {
    const allBytes = new Uint8Array(256);
    for (let i = 0; i < 256; i++) allBytes[i] = i;

    const encoded = encodeBytesToBase64(allBytes);
    const decoded = decodeBase64ToBytes(encoded);
    expect(Array.from(decoded)).toEqual(Array.from(allBytes));

    // Sliced TypedArray view with non-zero byteOffset
    const slice = allBytes.subarray(10, 25);
    const serializedSlice = await serializeWebSocketPayload(slice);
    expect(serializedSlice.dataType).toBe("binary");
    expect(serializedSlice.byteLength).toBe(15);

    const restoredBuf = deserializeWebSocketPayload(serializedSlice, "arraybuffer");
    expect(restoredBuf).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(new Uint8Array(restoredBuf))).toEqual(Array.from(slice));

    // Blob round-trip
    if (typeof Blob !== "undefined") {
      const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "application/octet-stream" });
      const serializedBlob = await serializeWebSocketPayload(blob);
      expect(serializedBlob.mimeType).toBe("application/octet-stream");
      const restoredBlob = deserializeWebSocketPayload(serializedBlob, "blob");
      expect(restoredBlob).toBeInstanceOf(Blob);
      const restoredBytes = new Uint8Array(await restoredBlob.arrayBuffer());
      expect(Array.from(restoredBytes)).toEqual([1, 2, 3, 4]);
    }
  });

  it("parses chunked text/event-stream SSE wire format accurately per WHATWG spec", () => {
    const received = [];
    const parser = createSSEParser((ev) => received.push(ev));

    // Feed split chunks including comments, \r\n, custom event, id persistence, multi-line data, retry, and invalid NULL id
    const stream =
      ": heartbeat comment\r\n" +
      "retry: 1500\r\n" +
      "id: evt-1\r\n" +
      "event: ticker\r\n" +
      "data: line 1\r\n" +
      "data: line 2\r\n" +
      "\r\n" +
      "id: bad\u0000id\n" +
      "data: second message\n\n";

    // Feed 5 characters at a time to stress-test arbitrary chunk boundaries
    for (let i = 0; i < stream.length; i += 5) {
      parser.feed(stream.slice(i, i + 5));
    }

    expect(received).toHaveLength(2);
    expect(received[0]).toEqual({
      type: "ticker",
      data: "line 1\nline 2",
      lastEventId: "evt-1",
      retry: 1500
    });
    expect(received[1]).toEqual({
      type: "message",
      data: "second message",
      lastEventId: "evt-1",
      retry: 1500
    });

    // Formatter round-trip
    const formatted = formatSSEEvent({ event: "alert", id: "99", data: "a\nb", retry: 2000 });
    const roundTripped = [];
    const parser2 = createSSEParser((ev) => roundTripped.push(ev));
    parser2.feed(formatted);
    expect(roundTripped).toEqual([{ type: "alert", data: "a\nb", lastEventId: "99", retry: 2000 }]);
  });

  it("replays events in strict recorded order in instant and accelerated modes", async () => {
    const events = [
      { seq: 2, type: "message", offsetMs: 200, data: "second" },
      { seq: 0, type: "open", offsetMs: 0 },
      { seq: 1, type: "message", offsetMs: 100, data: "first" },
      { seq: 3, type: "close", offsetMs: 300, code: 1000 }
    ];

    // Instant mode finishes in ~0ms in strict seq order
    const instantSeen = [];
    const instantStart = Date.now();
    await new Promise((resolve) => {
      const sched = new RealtimeScheduler(events, {
        timing: "instant",
        onEvent: (ev) => instantSeen.push(ev.type === "message" ? ev.data : ev.type),
        onComplete: resolve
      });
      sched.start();
    });
    const instantElapsed = Date.now() - instantStart;
    expect(instantSeen).toEqual(["open", "first", "second", "close"]);
    expect(instantElapsed).toBeLessThan(150);

    // Accelerated playback (10x faster: 300ms -> ~30ms) preserves intervals & order
    const accelSeen = [];
    const accelStart = Date.now();
    await new Promise((resolve) => {
      const sched = new RealtimeScheduler(events, {
        timing: "accelerated",
        speed: 10,
        onEvent: (ev) => accelSeen.push(ev.type === "message" ? ev.data : ev.type),
        onComplete: resolve
      });
      sched.start();
    });
    const accelElapsed = Date.now() - accelStart;
    expect(accelSeen).toEqual(["open", "first", "second", "close"]);
    expect(accelElapsed).toBeGreaterThanOrEqual(15);
    expect(accelElapsed).toBeLessThan(200);
  });

  it("supports deterministic virtual clock advanceBy(), step(), pause/resume, syncOutgoing, and leak-free stop()", () => {
    const events = [
      { seq: 0, type: "open", offsetMs: 0 },
      { seq: 1, type: "send", direction: "outgoing", offsetMs: 50, data: "hello" },
      { seq: 2, type: "message", direction: "incoming", offsetMs: 100, data: "reply-1" },
      { seq: 3, type: "message", direction: "incoming", offsetMs: 500, data: "reply-2" }
    ];

    const seen = [];
    const sched = new RealtimeScheduler(events, {
      timing: "realtime",
      speed: 1,
      syncOutgoing: true,
      onEvent: (ev) => seen.push(ev.data || ev.type)
    });

    // Advance virtual clock by 200ms -> dispatches open, then pauses waiting for outgoing send!
    sched.advanceBy(200);
    expect(seen).toEqual(["open"]);
    expect(sched.getState().status).toBe("waiting-outgoing");

    // Client sends outgoing message -> gate releases, now step() or advanceBy() delivers replies
    sched.notifyOutgoing();
    sched.pause();
    expect(sched.getState().status).toBe("paused");
    expect(sched.getState().activeTimers).toBe(0);

    expect(sched.step()?.data).toBe("reply-1");
    expect(sched.step()?.data).toBe("reply-2");
    expect(sched.getState().status).toBe("completed");
    expect(sched.getState().activeTimers).toBe(0);

    // Reset and stop cleans all timers immediately
    sched.reset();
    expect(sched.getState().status).toBe("idle");
    sched.start();
    sched.stop();
    expect(sched.getState().status).toBe("stopped");
    expect(sched.getState().activeTimers).toBe(0);
  });
});
