// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REDACTED_PLACEHOLDER,
  installHarness,
  installWebSocketHarness,
  type RealtimeSessionRecord
} from "../src/browser/index.js";

const OriginalWS = window.WebSocket;

afterEach(() => {
  window.WebSocket = OriginalWS;
  vi.restoreAllMocks();
});

interface FakeWSInstance {
  emitServerMessage(data: unknown): void;
  emitServerError(): void;
  emitServerClose(code?: number, reason?: string, wasClean?: boolean): void;
}

function createFakeNativeWebSocket(serverBehavior?: {
  onOpen?: (ws: FakeWSInstance) => void;
  onMessage?: (ws: FakeWSInstance, data: unknown) => void;
}) {
  const createdSpy = vi.fn();

  class FakeWebSocket extends EventTarget implements FakeWSInstance {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;

    readonly CONNECTING = 0;
    readonly OPEN = 1;
    readonly CLOSING = 2;
    readonly CLOSED = 3;

    url: string;
    protocol: string;
    extensions = "";
    bufferedAmount = 0;
    binaryType: BinaryType = "blob";
    readyState: number;

    constructor(url: string | URL, protocols?: string | string[]) {
      super();
      this.url = String(url);
      this.protocol = Array.isArray(protocols) ? protocols[0] || "" : protocols || "";
      this.readyState = FakeWebSocket.CONNECTING;
      createdSpy({ url: this.url, protocols });

      setTimeout(() => {
        if (this.readyState !== FakeWebSocket.CONNECTING) return;
        this.readyState = FakeWebSocket.OPEN;
        this.dispatchEvent(new Event("open"));
        serverBehavior?.onOpen?.(this);
      }, 2);
    }

    send(data: unknown) {
      serverBehavior?.onMessage?.(this, data);
    }

    close(code = 1000, reason = "") {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      setTimeout(() => {
        const ev = new Event("close");
        Object.defineProperties(ev, {
          code: { value: code },
          reason: { value: reason },
          wasClean: { value: true }
        });
        this.dispatchEvent(ev);
      }, 1);
    }

    emitServerMessage(data: unknown) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }

    emitServerError() {
      this.dispatchEvent(new Event("error"));
    }

    emitServerClose(code = 1000, reason = "", wasClean = true) {
      this.readyState = FakeWebSocket.CLOSED;
      const ev = new Event("close");
      Object.defineProperties(ev, {
        code: { value: code },
        reason: { value: reason },
        wasClean: { value: wasClean }
      });
      this.dispatchEvent(ev);
    }
  }

  return { FakeWebSocket: FakeWebSocket as unknown as typeof WebSocket, createdSpy };
}

describe("WebSocket Interceptor (v4.0.0)", () => {
  it("records full WebSocket lifecycle (text + binary + sanitization) and replays offline deterministically", async () => {
    const recordedSessions: RealtimeSessionRecord[] = [];
    const { FakeWebSocket, createdSpy } = createFakeNativeWebSocket({
      onOpen(ws) {
        setTimeout(
          () => ws.emitServerMessage(JSON.stringify({ type: "welcome", token: "ws-secret-1" })),
          5
        );
      },
      onMessage(ws, data) {
        if (typeof data === "string") {
          setTimeout(
            () => ws.emitServerMessage(JSON.stringify({ echo: JSON.parse(data).msg })),
            5
          );
        } else {
          setTimeout(() => {
            const bytes = new Uint8Array([9, 8, 7, 6]);
            ws.emitServerMessage(bytes.buffer);
          }, 5);
        }
      }
    });

    window.WebSocket = FakeWebSocket;

    const uninstallRecord = installWebSocketHarness({
      mode: "record",
      realtime: {
        onRecord: (session) => {
          recordedSessions.push(session);
        }
      }
    });

    try {
      const liveReceived: unknown[] = [];
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket("ws://localhost:8080/chat?token=query-secret-abc", ["chat.v1"]);
        ws.binaryType = "arraybuffer";
        ws.onerror = () => reject(new Error("Unexpected WS error"));
        ws.onmessage = (ev) => {
          liveReceived.push(ev.data);
          if (liveReceived.length === 1) {
            ws.send(JSON.stringify({ msg: "hi", password: "ws-password-999" }));
          } else if (liveReceived.length === 2) {
            ws.send(new Uint8Array([1, 2, 3]).buffer);
          } else if (liveReceived.length === 3) {
            ws.close(1000, "done");
          }
        };
        ws.onclose = () => resolve();
      });

      expect(liveReceived).toHaveLength(3);
      expect(JSON.parse(liveReceived[0] as string).token).toBe("ws-secret-1");
    } finally {
      uninstallRecord();
    }

    expect(createdSpy).toHaveBeenCalledTimes(1);
    expect(recordedSessions).toHaveLength(1);

    const saved = recordedSessions[0];
    expect(saved.kind).toBe("websocket");
    expect(saved.metadata?.negotiatedProtocol).toBe("chat.v1");
    expect(JSON.stringify(saved)).not.toContain("query-secret-abc");
    expect(JSON.stringify(saved)).not.toContain("ws-secret-1");
    expect(JSON.stringify(saved)).not.toContain("ws-password-999");
    expect(JSON.stringify(saved)).toContain(REDACTED_PLACEHOLDER);

    const offlineSpy = vi.fn(() => {
      throw new Error("Offline — real WebSocket must never be constructed!");
    });
    window.WebSocket = offlineSpy as unknown as typeof WebSocket;

    const uninstallReplay = installWebSocketHarness({
      mode: "replay",
      realtimeSessions: recordedSessions,
      realtime: { timing: "instant" }
    });

    try {
      const replayed: unknown[] = [];
      let closeEvent: CloseEvent | null = null;
      let openedProtocol = "";

      await new Promise<void>((resolve) => {
        const ws = new WebSocket("ws://localhost:8080/chat?token=other-token", ["chat.v1"]);
        ws.binaryType = "arraybuffer";
        ws.onopen = () => {
          openedProtocol = ws.protocol;
        };
        ws.onmessage = (ev) => {
          replayed.push(ev.data);
        };
        ws.onclose = (ev) => {
          closeEvent = ev;
          resolve();
        };
      });

      expect(offlineSpy).toHaveBeenCalledTimes(0);
      expect(openedProtocol).toBe("chat.v1");
      expect(replayed).toHaveLength(3);
      expect(JSON.parse(replayed[0] as string)).toEqual({
        type: "welcome",
        token: REDACTED_PLACEHOLDER
      });
      expect(JSON.parse(replayed[1] as string)).toEqual({ echo: "hi" });
      expect(replayed[2]).toBeInstanceOf(ArrayBuffer);
      expect(Array.from(new Uint8Array(replayed[2] as ArrayBuffer))).toEqual([9, 8, 7, 6]);
      expect(closeEvent!.code).toBe(1000);
      expect(closeEvent!.reason).toBe("done");
      expect(closeEvent!.wasClean).toBe(true);
    } finally {
      uninstallReplay();
    }
  });

  it("supports multiple simultaneous independent connections, error/unexpected close, and syncOutgoing", async () => {
    const sessions: RealtimeSessionRecord[] = [
      {
        id: "ws-room-a",
        kind: "websocket",
        signature: "WS::ws://localhost:8080/room/a",
        url: "ws://localhost:8080/room/a",
        events: [
          { seq: 0, type: "open", offsetMs: 0 },
          { seq: 1, type: "send", direction: "outgoing", offsetMs: 10, data: "join-a" },
          { seq: 2, type: "message", direction: "incoming", offsetMs: 20, data: "room-a-1" },
          { seq: 3, type: "message", direction: "incoming", offsetMs: 30, data: "room-a-2" },
          { seq: 4, type: "close", offsetMs: 40, code: 1000, reason: "bye-a", wasClean: true }
        ]
      },
      {
        id: "ws-room-b",
        kind: "websocket",
        signature: "WS::ws://localhost:8080/room/b",
        url: "ws://localhost:8080/room/b",
        events: [
          { seq: 0, type: "open", offsetMs: 0 },
          { seq: 1, type: "error", offsetMs: 15, message: "connection dropped" },
          { seq: 2, type: "close", offsetMs: 20, code: 1006, reason: "abnormal", wasClean: false }
        ]
      }
    ];

    window.WebSocket = vi.fn(() => {
      throw new Error("Offline");
    }) as unknown as typeof WebSocket;

    const harness = installHarness({
      mode: "replay",
      realtimeSessions: sessions,
      realtime: {
        timing: "instant",
        websocket: { syncOutgoing: true }
      }
    });

    try {
      const roomAMessages: unknown[] = [];
      let roomBErrored = false;
      let roomBClose: CloseEvent | null = null;

      const pA = new Promise<void>((resolve) => {
        const wsA = new WebSocket("ws://localhost:8080/room/a");
        expect(() => wsA.send("too-early")).toThrow(/CONNECTING/);
        wsA.onopen = () => {
          wsA.send("join-a");
        };
        wsA.onmessage = (ev) => roomAMessages.push(ev.data);
        wsA.onclose = () => resolve();
      });

      const pB = new Promise<void>((resolve) => {
        const wsB = new WebSocket("ws://localhost:8080/room/b");
        wsB.onerror = () => {
          roomBErrored = true;
        };
        wsB.onclose = (ev) => {
          roomBClose = ev;
          resolve();
        };
      });

      await Promise.all([pA, pB]);

      expect(roomAMessages).toEqual(["room-a-1", "room-a-2"]);
      expect(roomBErrored).toBe(true);
      expect(roomBClose!.code).toBe(1006);
      expect(roomBClose!.wasClean).toBe(false);
      expect(harness.getActiveConnections()).toHaveLength(0);
    } finally {
      harness.uninstall();
    }
  });

  it("handles replay miss, passthrough mode, and cleans up all timers on close/uninstall", async () => {
    const { FakeWebSocket, createdSpy } = createFakeNativeWebSocket();
    window.WebSocket = FakeWebSocket;

    const passHarness = installHarness({ mode: "passthrough" });
    try {
      const ws = new WebSocket("ws://localhost:8080/live");
      expect(ws).toBeInstanceOf(FakeWebSocket);
      expect(createdSpy).toHaveBeenCalledTimes(1);
    } finally {
      passHarness.uninstall();
    }

    const offlineSpy = vi.fn(() => {
      throw new Error("Offline");
    });
    window.WebSocket = offlineSpy as unknown as typeof WebSocket;

    const longSession: RealtimeSessionRecord = {
      id: "ws-long",
      kind: "websocket",
      signature: "WS::ws://localhost:8080/stream",
      url: "ws://localhost:8080/stream",
      events: [
        { seq: 0, type: "open", offsetMs: 0 },
        { seq: 1, type: "message", direction: "incoming", offsetMs: 10000, data: "late-msg" }
      ]
    };

    const replayHarness = installHarness({
      mode: "replay",
      realtimeSessions: [longSession],
      realtime: { timing: "realtime", speed: 1 }
    });

    try {
      const missResult = await new Promise<{ errored: boolean; code: number; wasClean: boolean }>(
        (resolve) => {
          let errored = false;
          const ws = new WebSocket("ws://localhost:8080/unknown");
          ws.onerror = () => {
            errored = true;
          };
          ws.onclose = (ev) => resolve({ errored, code: ev.code, wasClean: ev.wasClean });
        }
      );
      expect(missResult).toEqual({ errored: true, code: 1006, wasClean: false });
      expect(offlineSpy).toHaveBeenCalledTimes(0);

      const wsLong = new WebSocket("ws://localhost:8080/stream");
      expect(replayHarness.getActiveConnections()).toHaveLength(1);
      const handle = replayHarness.getActiveConnections()[0];
      wsLong.close(1000, "client-abort");
      expect(handle.scheduler!.getState().activeTimers).toBe(0);
      expect(replayHarness.getActiveConnections()).toHaveLength(0);
    } finally {
      replayHarness.uninstall();
    }

    expect(window.WebSocket).toBe(offlineSpy);
  });
});
