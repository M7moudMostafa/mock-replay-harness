import { afterEach, describe, expect, it } from "vitest";
import {
  installSSEHarness,
  installWebSocketHarness,
  type RealtimeSessionRecord
} from "../src/browser/index.js";
import {
  createNodeFetchEventSourceClass,
  createNodeWebSocketClientClass,
  startLocalSSEServer,
  startLocalWebSocketServer
} from "./helpers/realtime-servers.js";

const originalWebSocket = globalThis.WebSocket;
const originalEventSource = globalThis.EventSource;
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
  globalThis.WebSocket = originalWebSocket;
  globalThis.EventSource = originalEventSource;
});

describe("Real-Time Integration Tests (Real Local WebSocket & SSE Servers)", () => {
  it("records against a real local WebSocket server (text + binary), shuts down server, and replays 100% offline", async () => {
    if (typeof globalThis.WebSocket !== "function") {
      globalThis.WebSocket = createNodeWebSocketClientClass();
    }

    const server = await startLocalWebSocketServer((client) => {
      client.sendText(JSON.stringify({ event: "connected", server: "local-rfc6455" }));
      client.onMessage((payload, isBinary) => {
        if (!isBinary) {
          const parsed = JSON.parse(payload as string) as { text: string };
          client.sendText(JSON.stringify({ event: "reply", echo: parsed.text }));
        } else {
          client.sendBinary(Array.from(payload as Uint8Array).reverse());
        }
      });
    });
    cleanups.push(() => server.close());

    const recorded: RealtimeSessionRecord[] = [];
    const uninstallRecord = installWebSocketHarness({
      mode: "record",
      realtime: {
        onRecord: (session) => {
          recorded.push(session);
        }
      }
    });
    cleanups.push(() => uninstallRecord());

    const liveMessages: unknown[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${server.url}/ws/live`, ["demo.v1"]);
      ws.binaryType = "arraybuffer";
      ws.onerror = () => reject(new Error("WebSocket connection error"));
      ws.onmessage = (ev) => {
        liveMessages.push(ev.data);
        if (liveMessages.length === 1) {
          ws.send(JSON.stringify({ text: "hello real ws" }));
        } else if (liveMessages.length === 2) {
          ws.send(new Uint8Array([10, 20, 30, 40]));
        } else if (liveMessages.length === 3) {
          ws.close(1000, "complete");
        }
      };
      ws.onclose = () => resolve();
    });

    uninstallRecord();
    await server.close();

    expect(liveMessages).toHaveLength(3);
    expect(JSON.parse(liveMessages[0] as string)).toEqual({
      event: "connected",
      server: "local-rfc6455"
    });
    expect(JSON.parse(liveMessages[1] as string)).toEqual({
      event: "reply",
      echo: "hello real ws"
    });
    expect(Array.from(new Uint8Array(liveMessages[2] as ArrayBuffer))).toEqual([40, 30, 20, 10]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].metadata?.negotiatedProtocol).toBe("demo.v1");

    const uninstallReplay = installWebSocketHarness({
      mode: "replay",
      realtimeSessions: recorded,
      realtime: { timing: "instant" }
    });
    cleanups.push(() => uninstallReplay());

    const replayedMessages: unknown[] = [];
    let closedCode: number | null = null;
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${server.url}/ws/live`, ["demo.v1"]);
      ws.binaryType = "arraybuffer";
      ws.onerror = () => reject(new Error("Should not error during offline replay"));
      ws.onmessage = (ev) => replayedMessages.push(ev.data);
      ws.onclose = (ev) => {
        closedCode = ev.code;
        resolve();
      };
    });

    expect(replayedMessages).toHaveLength(3);
    expect(JSON.parse(replayedMessages[0] as string)).toEqual({
      event: "connected",
      server: "local-rfc6455"
    });
    expect(JSON.parse(replayedMessages[1] as string)).toEqual({
      event: "reply",
      echo: "hello real ws"
    });
    expect(Array.from(new Uint8Array(replayedMessages[2] as ArrayBuffer))).toEqual([
      40, 30, 20, 10
    ]);
    expect(closedCode).toBe(1000);
  });

  it("records against a real local SSE server (named events + Last-Event-ID reconnect), shuts down server, and replays offline", async () => {
    globalThis.EventSource = createNodeFetchEventSourceClass(globalThis.fetch);

    const server = await startLocalSSEServer((stream) => {
      if (stream.connectionNumber === 1) {
        stream.send({ retry: 20, id: "1", data: JSON.stringify({ phase: "init" }) });
        stream.send({ event: "metric", id: "2", data: JSON.stringify({ cpu: 42 }) });
        setTimeout(() => stream.end(), 10);
      } else {
        stream.send({
          event: "metric",
          id: "3",
          data: JSON.stringify({ cpu: 55, resumedFrom: stream.lastEventId })
        });
      }
    });
    cleanups.push(() => server.close());

    const recorded: RealtimeSessionRecord[] = [];
    const uninstallRecord = installSSEHarness({
      mode: "record",
      realtime: {
        onRecord: (session) => {
          recorded.push(session);
        }
      }
    });
    cleanups.push(() => uninstallRecord());

    const liveEvents: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve) => {
      const es = new EventSource(`${server.url}/events/metrics`);
      es.onopen = () => liveEvents.push({ type: "open" });
      es.onerror = () => liveEvents.push({ type: "error" });
      es.onmessage = (ev) =>
        liveEvents.push({ type: "message", id: ev.lastEventId, data: JSON.parse(ev.data) });
      es.addEventListener("metric", (rawEv) => {
        const ev = rawEv;
        liveEvents.push({ type: "metric", id: ev.lastEventId, data: JSON.parse(ev.data) });
        if (ev.lastEventId === "3") {
          es.close();
          resolve();
        }
      });
    });

    uninstallRecord();
    expect(server.getConnectionCount()).toBe(2);
    await server.close();

    expect(recorded).toHaveLength(1);
    expect(recorded[0].metadata?.reconnectCount).toBe(1);
    expect(liveEvents).toEqual([
      { type: "open" },
      { type: "message", id: "1", data: { phase: "init" } },
      { type: "metric", id: "2", data: { cpu: 42 } },
      { type: "error" },
      { type: "open" },
      { type: "metric", id: "3", data: { cpu: 55, resumedFrom: "2" } }
    ]);

    const uninstallReplay = installSSEHarness({
      mode: "replay",
      realtimeSessions: recorded,
      realtime: { timing: "instant" }
    });
    cleanups.push(() => uninstallReplay());

    const replayEvents: Array<Record<string, unknown>> = [];
    await new Promise<void>((resolve) => {
      const es = new EventSource(`${server.url}/events/metrics`);
      es.onopen = () => replayEvents.push({ type: "open" });
      es.onerror = () => replayEvents.push({ type: "error" });
      es.onmessage = (ev) =>
        replayEvents.push({ type: "message", id: ev.lastEventId, data: JSON.parse(ev.data) });
      es.addEventListener("metric", (rawEv) => {
        const ev = rawEv;
        replayEvents.push({ type: "metric", id: ev.lastEventId, data: JSON.parse(ev.data) });
        if (ev.lastEventId === "3") {
          resolve();
        }
      });
    });

    expect(replayEvents).toEqual(liveEvents);
  });
});
