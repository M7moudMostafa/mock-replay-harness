// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CompatEventRegistry,
  createCompatCloseEvent,
  createCompatEvent,
  createCompatMessageEvent,
  extractUrlOrigin
} from "../src/browser/events.js";
import {
  MockReplayEngine,
  installFetchHarness,
  installHarness,
  installSSEHarness,
  installWebSocketHarness,
  installXHRHarness,
  type FixtureEntry,
  type RealtimeSessionRecord
} from "../src/browser/index.js";

const origFetch = window.fetch;
const origXHR = window.XMLHttpRequest;
const origWS = window.WebSocket;
const origES = window.EventSource;
const origEvent = globalThis.Event;
const origMessageEvent = globalThis.MessageEvent;
const origCloseEvent = globalThis.CloseEvent;

afterEach(() => {
  window.fetch = origFetch;
  window.XMLHttpRequest = origXHR;
  window.WebSocket = origWS;
  window.EventSource = origES;
  globalThis.Event = origEvent;
  globalThis.MessageEvent = origMessageEvent;
  globalThis.CloseEvent = origCloseEvent;
  vi.restoreAllMocks();
});

describe("Browser Shared Events Helpers (events.ts)", () => {
  it("handles native and fallback Event/MessageEvent/CloseEvent, URL origin, and EventRegistry listeners", () => {
    expect(extractUrlOrigin("http://[::1", "http://localhost")).toBe("");
    expect(extractUrlOrigin("http://example.com/a", "http://localhost")).toBe("http://example.com");

    // Registry with once, remove, null listener, EventListenerObject
    const reg = new CompatEventRegistry();
    const calls: string[] = [];
    const fn = () => calls.push("fn");
    const onceFn = () => calls.push("once");
    const objListener = { handleEvent: () => calls.push("obj") };
    reg.add("open", null);
    reg.remove("open", null);
    reg.add("open", fn);
    reg.add("open", onceFn, { once: true });
    reg.add("open", objListener);
    reg.dispatch({}, { type: "open" });
    reg.remove("open", fn);
    reg.dispatch({}, { type: "open" });
    expect(calls).toEqual(["fn", "once", "obj", "obj"]);

    // Deterministic coverage of createCompatCloseEvent across all Node/DOM runtimes:
    // 1. Working native CloseEvent preserving code, reason, and wasClean
    globalThis.CloseEvent = class WorkingCloseEvent {
      readonly type: string;
      readonly code: number;
      readonly reason: string;
      readonly wasClean: boolean;
      constructor(type: string, init: CloseEventInit = {}) {
        this.type = type;
        this.code = init.code ?? 0;
        this.reason = init.reason ?? "";
        this.wasClean = init.wasClean ?? false;
      }
    } as unknown as typeof CloseEvent;
    const nativeClose = createCompatCloseEvent(1001, "going away", false);
    expect(nativeClose.code).toBe(1001);
    expect(nativeClose.reason).toBe("going away");
    expect(nativeClose.wasClean).toBe(false);

    // 2. CloseEvent ignoring code / reason / wasClean init fields (falls back to defineProperties)
    for (const badOverride of [
      { code: 0, reason: "going away", wasClean: false },
      { code: 1001, reason: "", wasClean: false },
      { code: 1001, reason: "going away", wasClean: true }
    ]) {
      globalThis.CloseEvent = class MismatchedCloseEvent {
        readonly type = "close";
        readonly code = badOverride.code;
        readonly reason = badOverride.reason;
        readonly wasClean = badOverride.wasClean;
      } as unknown as typeof CloseEvent;
      const fallbackClose = createCompatCloseEvent(1001, "going away", false);
      expect(fallbackClose.code).toBe(1001);
      expect(fallbackClose.reason).toBe("going away");
      expect(fallbackClose.wasClean).toBe(false);
    }

    // 3. Fallback paths when global Event / MessageEvent / CloseEvent are unavailable or throw
    globalThis.Event = undefined as unknown as typeof Event;
    globalThis.MessageEvent = undefined as unknown as typeof MessageEvent;
    globalThis.CloseEvent = undefined as unknown as typeof CloseEvent;
    expect(createCompatCloseEvent(1002, "no-ctor", false).code).toBe(1002);

    globalThis.CloseEvent = class BrokenCloseEvent {
      constructor() {
        throw new Error("unsupported");
      }
    } as unknown as typeof CloseEvent;

    expect(createCompatEvent("ping").type).toBe("ping");
    const msg = createCompatMessageEvent("message", "hi");
    expect(msg.data).toBe("hi");
    const closeEv = createCompatCloseEvent();
    expect(closeEv.code).toBe(1000);
    expect(closeEv.wasClean).toBe(true);
  });
});

describe("Browser Fetch Interceptor Edge Cases (fetch.ts)", () => {
  it("supports URL and Request inputs, replayDelayMs, null/invalid JSON bodies, stripped headers, and missing fetch error", async () => {
    const recorded: FixtureEntry[] = [];
    window.fetch = vi.fn(async () => {
      return new Response("{invalid-json", {
        status: 200,
        headers: {
          "Content-Type": "application/problem+json",
          "Content-Length": "13",
          "Transfer-Encoding": "chunked"
        }
      });
    });

    const uninstallRec = installFetchHarness({
      mode: "record",
      onRecord: (e) => {
        recorded.push(e);
      }
    });

    try {
      await window.fetch(new URL("http://localhost:3000/api/url-obj"));
      const reqObj = new Request("http://localhost:3000/api/req-obj", {
        method: "POST",
        headers: { "X-Req": "1" },
        body: JSON.stringify({ ok: true })
      });
      await window.fetch(reqObj);

      // Request with unreadable clone().text() fallback
      const badReq = {
        url: "http://localhost:3000/api/bad-req",
        method: "POST",
        headers: new Headers(),
        body: "stream",
        clone: () => ({
          text: () => Promise.reject(new Error("already read"))
        })
      } as unknown as Request;
      await window.fetch(badReq);
    } finally {
      uninstallRec();
    }

    expect(recorded).toHaveLength(3);
    expect(recorded[0].response.body).toBe("{invalid-json");

    // Replay with delay, null body, text body without content-type, object body without content-type, stripped headers
    const fixtures: FixtureEntry[] = [
      {
        signature: "GET::http://localhost:3000/null-body::null",
        recordedAt: new Date().toISOString(),
        request: { method: "GET", url: "http://localhost:3000/null-body", headers: {}, body: null },
        response: {
          status: 0,
          headers: { "content-length": "99", "x-keep": "yes" },
          body: null
        }
      },
      {
        signature: "GET::http://localhost:3000/plain-body::null",
        recordedAt: new Date().toISOString(),
        request: {
          method: "GET",
          url: "http://localhost:3000/plain-body",
          headers: {},
          body: null
        },
        response: { status: 200, headers: {}, body: "hello" }
      },
      {
        signature: "GET::http://localhost:3000/obj-body::null",
        recordedAt: new Date().toISOString(),
        request: { method: "GET", url: "http://localhost:3000/obj-body", headers: {}, body: null },
        response: { status: 200, headers: {}, body: { ok: 1 } }
      }
    ];

    const uninstallRep = installFetchHarness({
      mode: "replay",
      replayDelayMs: 5,
      fixtures
    });

    try {
      const rNull = await window.fetch("http://localhost:3000/null-body");
      expect(rNull.status).toBe(200);
      expect(rNull.headers.get("content-length")).toBeNull();
      expect(rNull.headers.get("x-keep")).toBe("yes");
      expect(await rNull.text()).toBe("");

      const rPlain = await window.fetch("http://localhost:3000/plain-body");
      expect(rPlain.headers.get("content-type")).toContain("text/plain");

      const rObj = await window.fetch("http://localhost:3000/obj-body");
      expect(rObj.headers.get("content-type")).toContain("application/json");
    } finally {
      uninstallRep();
    }

    // Pending replay timer cancelled cleanly on uninstall
    const uninstallSlow = installFetchHarness({
      mode: "replay",
      replayDelayMs: 5000,
      fixtures
    });
    void window.fetch("http://localhost:3000/plain-body");
    await new Promise((r) => setTimeout(r, 5));
    uninstallSlow();

    // Missing fetch throws descriptive error
    window.fetch = undefined as unknown as typeof window.fetch;
    expect(() => installFetchHarness()).toThrow(/fetch is not available/);
  });
});

describe("Browser XHR Interceptor Edge Cases (xhr.ts)", () => {
  it("covers sync/async replay, abort, URL input, credentials, responseTypes, passthrough, sequence exhausted, record errors, and missing XHR", async () => {
    const engine = new MockReplayEngine({
      mode: "replay",
      exclude: ["/passthrough"],
      sequencing: { enabled: true, onExhausted: "error" },
      fixtures: [
        {
          signature: "GET::/sync-json::null",
          recordedAt: new Date().toISOString(),
          sequenceIndex: 0,
          request: { method: "GET", url: "/sync-json", headers: {}, body: null },
          response: { status: 200, statusText: "OK", headers: {}, body: '{"a":1}' }
        },
        {
          signature: "GET::/bad-json::null",
          recordedAt: new Date().toISOString(),
          request: { method: "GET", url: "/bad-json", headers: {}, body: null },
          response: { status: 0, headers: {}, body: "{not-json" }
        },
        {
          signature: "GET::/null-body::null",
          recordedAt: new Date().toISOString(),
          request: { method: "GET", url: "/null-body", headers: {}, body: null },
          response: { status: 200, headers: {}, body: null }
        },
        {
          signature: "GET::/obj-body::null",
          recordedAt: new Date().toISOString(),
          request: { method: "GET", url: "/obj-body", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { x: 1 } }
        }
      ]
    });

    const realAborts: number[] = [];
    const realMimes: string[] = [];

    class FakeRealXHR extends EventTarget {
      readyState = 0;
      status = 200;
      statusText = "OK";
      responseText = "";
      response: unknown = "";
      responseType: XMLHttpRequestResponseType = "";
      responseURL = "/real";
      responseXML: Document | null = null;
      upload = {} as XMLHttpRequestUpload;
      timeout = 0;
      withCredentials = false;
      private _headers = "content-type: application/json\r\nbadline\r\nx-ok: 1";

      open(_m: string, url: string) {
        this.responseURL = url;
        this.readyState = 1;
      }
      setRequestHeader() {}
      overrideMimeType(mime: string) {
        realMimes.push(mime);
      }
      getResponseHeader(name: string) {
        return name.toLowerCase() === "content-type"
          ? this.responseURL.includes("plain")
            ? "text/plain"
            : "application/json"
          : null;
      }
      getAllResponseHeaders() {
        return this.responseURL.includes("empty-hdr") ? "" : this._headers;
      }
      abort() {
        realAborts.push(1);
      }
      send() {
        this.readyState = 4;
        if (this.responseType === "json") {
          this.response = { fromJson: true };
        } else if (this.responseURL.includes("badjson")) {
          this.responseText = "{oops";
        } else if (this.responseURL.includes("plain")) {
          this.responseText = "plain-text";
        } else {
          this.responseText = JSON.stringify({ live: true });
        }
        setTimeout(() => {
          this.dispatchEvent(new Event("load"));
          this.dispatchEvent(new Event("loadend"));
        }, 0);
      }
    }

    window.XMLHttpRequest = FakeRealXHR as unknown as typeof XMLHttpRequest;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const uninstall = installXHRHarness(engine);

    try {
      // 1. Sync replay with URL object, responseType="json" on JSON string, getters & removeEventListener
      const xhr1 = new XMLHttpRequest();
      const listener = vi.fn();
      xhr1.addEventListener("load", listener);
      xhr1.removeEventListener("load", listener);
      xhr1.responseType = "json";
      xhr1.open("GET", new URL("http://localhost/sync-json"), false);
      xhr1.send();
      expect(xhr1.response).toEqual({ a: 1 });
      expect(xhr1.statusText).toBe("OK");
      expect(xhr1.responseURL).toBe("http://localhost/sync-json");
      expect(xhr1.responseXML).toBeNull();
      expect(xhr1.upload).toBeUndefined();
      expect(xhr1.getResponseHeader("missing")).toBeNull();
      expect(listener).not.toHaveBeenCalled();

      // 2. Sync sequence exhausted error (MockReplaySequenceExhaustedError)
      const xhrEx = new XMLHttpRequest();
      let exErrored = false;
      xhrEx.onerror = () => {
        exErrored = true;
      };
      xhrEx.open("GET", "/sync-json", false);
      xhrEx.send();
      expect(exErrored).toBe(true);
      expect(warnSpy).toHaveBeenCalled();

      // 3. Invalid JSON string with responseType="json" -> response null, null body, object body content-type default
      const xhrBad = new XMLHttpRequest();
      xhrBad.responseType = "json";
      xhrBad.open("GET", "/bad-json", false);
      xhrBad.send();
      expect(xhrBad.response).toBeNull();
      expect(xhrBad.status).toBe(200);

      const xhrNull = new XMLHttpRequest();
      xhrNull.open("GET", "/null-body", false);
      xhrNull.send();
      expect(xhrNull.responseText).toBe("");

      const xhrObj = new XMLHttpRequest();
      xhrObj.open("GET", "/obj-body", false);
      xhrObj.send();
      expect(xhrObj.getResponseHeader("content-type")).toBe("application/json");
      xhrObj.overrideMimeType("text/plain"); // no-op without realXhr

      // 4. Synchronous abort inside loadstart + async abort cancelling pending timer
      const xhrAbortSync = new XMLHttpRequest();
      xhrAbortSync.onloadstart = () => xhrAbortSync.abort();
      xhrAbortSync.open("GET", "/obj-body", false);
      xhrAbortSync.send();
      expect(xhrAbortSync.status).toBe(0);

      const xhrAbortAsync = new XMLHttpRequest();
      xhrAbortAsync.open("GET", "/obj-body", true);
      xhrAbortAsync.send();
      xhrAbortAsync.abort();
      expect(xhrAbortAsync.readyState).toBe(4);

      // 5. Passthrough XHR forwarding with credentials + overrideMimeType + real getters + abort
      await new Promise<void>((resolve) => {
        const xhrPass = new XMLHttpRequest();
        xhrPass.open("GET", "/passthrough/empty-hdr", true, "user", "pass");
        xhrPass.onload = () => {
          expect(xhrPass.readyState).toBe(4);
          expect(xhrPass.status).toBe(200);
          expect(xhrPass.statusText).toBe("OK");
          expect(xhrPass.responseText).toContain("live");
          expect(xhrPass.response).toBe("");
          expect(xhrPass.responseURL).toContain("passthrough");
          expect(xhrPass.responseXML).toBeNull();
          expect(xhrPass.upload).toBeDefined();
          expect(xhrPass.getResponseHeader("content-type")).toBe("application/json");
          expect(xhrPass.getAllResponseHeaders()).toBe("");
          xhrPass.overrideMimeType("application/json");
          xhrPass.abort();
          resolve();
        };
        xhrPass.send();
      });
      expect(realMimes).toEqual(["application/json"]);
      expect(realAborts).toHaveLength(1);

      // 6. Record mode with responseType="json", plain text, invalid JSON, and onRecord rejection warning
      engine.setMode("record");
      for (const pathCase of [
        { url: "/rec-json", rt: "json" as const },
        { url: "/rec-plain", rt: "" as const },
        { url: "/rec-badjson", rt: "" as const }
      ]) {
        await new Promise<void>((resolve) => {
          const xhr = new XMLHttpRequest();
          xhr.responseType = pathCase.rt;
          xhr.open("GET", pathCase.url, true);
          xhr.onloadend = () => resolve();
          xhr.send();
        });
      }
    } finally {
      uninstall();
    }

    // Record error warning + uninstall clearing pending timer
    const failingRecordUninstall = installXHRHarness({
      mode: "record",
      onRecord: () => {
        throw new Error("disk full");
      }
    });
    await new Promise<void>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "/rec-fail", true);
      xhr.onloadend = () => resolve();
      xhr.send();
    });
    failingRecordUninstall();

    const slowUninstall = installXHRHarness({
      mode: "replay",
      replayDelayMs: 5000,
      fixtures: [
        {
          signature: "GET::/slow::null",
          recordedAt: new Date().toISOString(),
          request: { method: "GET", url: "/slow", headers: {}, body: null },
          response: { status: 200, headers: {}, body: "ok" }
        }
      ]
    });
    const slowXhr = new XMLHttpRequest();
    slowXhr.open("GET", "/slow", true);
    slowXhr.send();
    slowUninstall();

    window.XMLHttpRequest = undefined as unknown as typeof XMLHttpRequest;
    expect(() => installXHRHarness()).toThrow(/XMLHttpRequest is not available/);
  });
});

describe("Browser WebSocket & SSE Edge Cases (websocket.ts, sse.ts, browser/index.ts)", () => {
  it("covers WebSocket getters, binaryType, recordBinary:false, Blob serialization error, flush/stop/close, and missing WebSocket", async () => {
    class MockRealWS extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      url: string;
      readyState = 0;
      bufferedAmount = 12;
      protocol = "v1";
      extensions = "permessage-deflate";
      binaryType: BinaryType = "blob";

      constructor(url: string | URL) {
        super();
        this.url = String(url);
      }
      send() {}
      close() {
        this.readyState = 3;
      }
      triggerOpen() {
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
      }
      triggerMessage(data: unknown) {
        this.dispatchEvent(new MessageEvent("message", { data }));
      }
      triggerError(msg?: string) {
        const ev = new Event("error") as Event & { message?: string };
        if (msg) ev.message = msg;
        this.dispatchEvent(ev);
      }
      triggerClose() {
        this.readyState = 3;
        this.dispatchEvent(new Event("close"));
      }
    }

    let lastReal: MockRealWS | null = null;
    const captureRealWs = (instance: MockRealWS) => {
      lastReal = instance;
    };
    window.WebSocket = class extends MockRealWS {
      constructor(url: string | URL) {
        super(url);
        captureRealWs(this);
      }
    } as unknown as typeof WebSocket;

    const recordEngine = new MockReplayEngine({
      mode: "record",
      realtime: {
        websocket: { recordBinary: false },
        onRecord: () => {
          throw new Error("persist failed");
        }
      }
    });

    const uninstallRec = installWebSocketHarness(recordEngine);
    try {
      const ws = new WebSocket(new URL("ws://localhost:8080/rec"), "v1");
      expect(ws.url).toBe("ws://localhost:8080/rec");
      expect(ws.readyState).toBe(0);
      expect(ws.bufferedAmount).toBe(12);
      expect(ws.protocol).toBe("v1");
      expect(ws.extensions).toBe("permessage-deflate");
      expect(ws.binaryType).toBe("blob");
      ws.binaryType = "arraybuffer";
      expect(ws.binaryType).toBe("arraybuffer");

      const listener = vi.fn();
      ws.addEventListener("open", listener);
      ws.removeEventListener("open", listener);

      lastReal!.triggerOpen();
      lastReal!.triggerMessage(new Uint8Array([1, 2]).buffer); // omitted because recordBinary: false
      lastReal!.triggerError("boom");
      lastReal!.triggerError();
      const [handle] = recordEngine.getActiveConnections();
      await handle.flush!().catch(() => {});
      handle.stop();
      // Second stop / close after finalized
      lastReal!.triggerClose();
      handle.close(1000, "done");
    } finally {
      uninstallRec();
    }

    // Broken Blob serialization rejection fallback in recording
    const blobEngine = new MockReplayEngine({ mode: "record" });
    const unBlob = installWebSocketHarness(blobEngine);
    const wsBlob = new WebSocket("ws://localhost:8080/blob");
    lastReal!.triggerOpen();
    const brokenBlob = new Blob(["hi"]);
    vi.spyOn(brokenBlob, "arrayBuffer").mockRejectedValueOnce(new Error("blob fail"));
    lastReal!.triggerMessage(brokenBlob);
    // Throwing realWs.close on stop
    vi.spyOn(lastReal!, "close").mockImplementationOnce(() => {
      throw new Error("close fail");
    });
    unBlob();
    expect(wsBlob).toBeDefined();

    // Replay edge cases: message without prior open, send after close, duplicate close, handle.stop/close, miss stopped before timer
    const replaySessions: RealtimeSessionRecord[] = [
      {
        id: "ws-no-open",
        kind: "websocket",
        signature: "WS::ws://localhost:8080/no-open",
        url: "ws://localhost:8080/no-open",
        events: [
          { seq: 0, type: "message", offsetMs: 0, data: "implicit-open" },
          { seq: 1, type: "open", offsetMs: 5, protocol: "p1", extensions: "ext1" }
        ]
      }
    ];
    const repEngine = new MockReplayEngine({
      mode: "replay",
      realtimeSessions: replaySessions,
      realtime: { timing: "instant" }
    });
    const unRep = installWebSocketHarness(repEngine);
    try {
      const ws = new WebSocket("ws://localhost:8080/no-open");
      expect(ws.url).toBe("ws://localhost:8080/no-open");
      expect(ws.bufferedAmount).toBe(0);
      expect(ws.extensions).toBe("");
      expect(ws.binaryType).toBe("blob");
      const [h] = repEngine.getActiveConnections();
      await new Promise((r) => setTimeout(r, 20));
      h.close();
      ws.send("ignored-after-close");
      ws.close(); // already closing/closed no-op

      // Miss handle stopped immediately before timer fires
      const wsMiss = new WebSocket("ws://localhost:8080/miss-stop");
      const [missHandle] = repEngine.getActiveConnections();
      missHandle.close();
      expect(wsMiss.readyState).toBe(3);
      await new Promise((r) => setTimeout(r, 10));

      // Replay handle stopped via uninstall
      new WebSocket("ws://localhost:8080/no-open");
      const [h2] = repEngine.getActiveConnections();
      h2.stop();
    } finally {
      unRep();
    }

    // Passthrough with protocols vs without protocols
    const passUn = installWebSocketHarness({ mode: "passthrough" });
    new WebSocket("ws://localhost:8080/p1");
    new WebSocket("ws://localhost:8080/p2", ["proto"]);
    passUn();

    // Missing WebSocket throws
    window.WebSocket = undefined as unknown as typeof WebSocket;
    expect(() => installWebSocketHarness()).toThrow(/WebSocket is not available/);
  });

  it("covers SSE getters, server-initiated close, flush/stop, persist errors, replay events without open, and missing EventSource", async () => {
    class MockRealES extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      url: string;
      withCredentials: boolean;
      readyState = 0;
      constructor(url: string | URL, init: EventSourceInit = {}) {
        super();
        this.url = String(url);
        this.withCredentials = Boolean(init.withCredentials);
      }
      close() {
        this.readyState = 2;
      }
      triggerMessage(type: string, data: unknown) {
        this.dispatchEvent(new MessageEvent(type, { data }));
      }
      triggerServerClose() {
        this.readyState = 2;
        this.dispatchEvent(new Event("error"));
      }
    }

    let lastEs: MockRealES | null = null;
    const captureRealEs = (instance: MockRealES) => {
      lastEs = instance;
    };
    window.EventSource = class extends MockRealES {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        captureRealEs(this);
      }
    } as unknown as typeof EventSource;

    const recEngine = new MockReplayEngine({
      mode: "record",
      realtime: {
        onRecord: () => {
          throw new Error("sse persist fail");
        }
      }
    });
    const unRec = installSSEHarness(recEngine);
    try {
      const es = new EventSource(new URL("http://localhost:3000/sse-rec"), {
        withCredentials: true
      });
      expect(es.url).toBe("http://localhost:3000/sse-rec");
      expect(es.withCredentials).toBe(true);
      const fn = vi.fn();
      es.addEventListener("custom", null as unknown as EventListener);
      es.addEventListener("custom", fn);
      es.addEventListener("custom", fn); // already mirrored
      es.removeEventListener("custom", fn);
      lastEs!.triggerMessage("custom", 123);
      lastEs!.triggerMessage("custom", null);
      const [handle] = recEngine.getActiveConnections();
      await handle.flush!().catch(() => {});
      lastEs!.triggerServerClose(); // triggers finalize("server")
      es.close(); // already closed no-op
    } finally {
      unRec();
    }

    // Stop while open + realEs.close throws
    const unRec2 = installSSEHarness({ mode: "record" });
    new EventSource("http://localhost:3000/sse-stop");
    const closeSpy = vi.spyOn(lastEs!, "close").mockImplementationOnce(() => {
      throw new Error("close boom");
    });
    unRec2();
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // Replay edge cases: message before open, error without readyState, error with CLOSED readyState, close event, miss stopped before timer
    const sseSessions: RealtimeSessionRecord[] = [
      {
        id: "sse-1",
        kind: "sse",
        signature: "SSE::http://localhost:3000/s1",
        url: "http://localhost:3000/s1",
        events: [
          { seq: 0, type: "message", offsetMs: 0 },
          { seq: 1, type: "error", offsetMs: 5 },
          { seq: 2, type: "error", readyState: 2, offsetMs: 10 },
          { seq: 3, type: "message", offsetMs: 15, data: "after-closed" }
        ]
      },
      {
        id: "sse-2",
        kind: "sse",
        signature: "SSE::http://localhost:3000/s2",
        url: "http://localhost:3000/s2",
        events: [
          { seq: 0, type: "open", offsetMs: 0 },
          { seq: 1, type: "close", offsetMs: 5 }
        ]
      }
    ];
    const repEngine = new MockReplayEngine({
      mode: "replay",
      realtimeSessions: sseSessions,
      realtime: { timing: "instant" }
    });
    const unRep = installSSEHarness(repEngine);
    try {
      const es1 = new EventSource("http://localhost:3000/s1");
      expect(es1.url).toBe("http://localhost:3000/s1");
      expect(es1.withCredentials).toBe(false);
      await new Promise((r) => setTimeout(r, 30));
      expect(es1.readyState).toBe(2);

      const es2 = new EventSource("http://localhost:3000/s2");
      await new Promise((r) => setTimeout(r, 20));
      expect(es2.readyState).toBe(2);

      // Miss stopped immediately via handle.close()
      new EventSource("http://localhost:3000/miss-sse");
      const [missH] = repEngine.getActiveConnections();
      missH.close();
      await new Promise((r) => setTimeout(r, 10));

      // Replay handle.close() & handle.stop()
      new EventSource("http://localhost:3000/s2");
      const [repH] = repEngine.getActiveConnections();
      repH.close();
      new EventSource("http://localhost:3000/s2");
      const [repH2] = repEngine.getActiveConnections();
      repH2.stop();
    } finally {
      unRep();
    }

    window.EventSource = undefined as unknown as typeof EventSource;
    expect(() => installSSEHarness()).toThrow(/EventSource is not available/);
  });

  it("covers remaining fetch, XHR, WebSocket, and SSE edge branches (abort in loadstart, +json, default close, pending miss timers)", async () => {
    // 1. Fetch Request-like object with empty method falling back to GET
    const fetchEngine = new MockReplayEngine({
      mode: "replay",
      fixtures: [
        {
          signature: "GET::/api/no-method::null",
          recordedAt: "2026-01-01T00:00:00Z",
          request: { method: "GET", url: "/api/no-method", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { ok: true } }
        }
      ]
    });
    const unFetch = installFetchHarness(fetchEngine);
    try {
      const res = await fetch({
        url: "/api/no-method",
        method: "",
        headers: new Headers(),
        body: null
      } as unknown as Request);
      expect(await res.json()).toEqual({ ok: true });
    } finally {
      unFetch();
    }

    // 2. XHR: abort synchronously inside onloadstart during replay, +json content-type, invalid header line,
    //    empty responseText, missing content-type, and non-Error onRecord rejection
    const xhrReplayEngine = new MockReplayEngine({
      mode: "replay",
      fixtures: [
        {
          signature: "GET::/api/abort-ls::null",
          recordedAt: "2026-01-01T00:00:00Z",
          request: { method: "GET", url: "/api/abort-ls", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { ok: true } }
        }
      ]
    });
    const unXhrRep = installXHRHarness(xhrReplayEngine);
    try {
      const xhr = new XMLHttpRequest();
      let loaded = false;
      xhr.onloadstart = () => xhr.abort();
      xhr.onload = () => {
        loaded = true;
      };
      xhr.open("GET", "/api/abort-ls", false);
      xhr.send();
      expect(loaded).toBe(false);
    } finally {
      unXhrRep();
    }

    let nextHeaders = ":invalid-header\r\ncontent-type: application/problem+json\r\n";
    let nextBody = '{"problem":true}';
    class CustomFakeXHR extends EventTarget {
      status = 200;
      statusText = "OK";
      responseType: XMLHttpRequestResponseType = "";
      timeout = 0;
      withCredentials = false;
      responseText = "";
      response: unknown = null;
      open() {}
      setRequestHeader() {}
      getAllResponseHeaders() {
        return nextHeaders;
      }
      getResponseHeader(name: string) {
        if (name.toLowerCase() === "content-type") {
          const m = nextHeaders.match(/content-type:\s*([^\r\n]+)/i);
          return m ? m[1] : null;
        }
        return null;
      }
      send() {
        this.responseText = nextBody;
        this.response = nextBody;
        this.dispatchEvent(new Event("load"));
        this.dispatchEvent(new Event("loadend"));
      }
    }
    const origXhr = window.XMLHttpRequest;
    window.XMLHttpRequest = CustomFakeXHR as unknown as typeof XMLHttpRequest;
    try {
      const xhrRecEngine = new MockReplayEngine({
        mode: "record",
        onRecord: () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- intentionally tests non-Error throw handling
          throw "non-error-record-failure";
        }
      });
      const unXhrRec = installXHRHarness(xhrRecEngine);
      try {
        // +json with JSON text + invalid header line + non-Error rejection
        await new Promise<void>((resolve) => {
          const x = new XMLHttpRequest();
          x.onloadend = () => resolve();
          x.open("GET", "/api/problem");
          x.send();
        });
        // +json with empty responseText and no content-type header
        nextHeaders = "";
        nextBody = "";
        await new Promise<void>((resolve) => {
          const x = new XMLHttpRequest();
          x.onloadend = () => resolve();
          x.open("GET", "/api/empty-ct");
          x.send();
        });
      } finally {
        unXhrRec();
      }
    } finally {
      window.XMLHttpRequest = origXhr;
    }

    // 3. WebSocket: replay close with omitted code/reason/wasClean & explicit wasClean:false,
    //    recording with empty protocol/extensions, and uninstalling while replay miss timer is pending
    const wsEdgeEngine = new MockReplayEngine({
      mode: "replay",
      realtime: { timing: "instant" },
      realtimeSessions: [
        {
          id: "ws-close-defaults",
          kind: "websocket",
          signature: "WS::ws://localhost:8080/close-def",
          url: "ws://localhost:8080/close-def",
          events: [{ seq: 0, type: "close", offsetMs: 0 }]
        },
        {
          id: "ws-close-explicit",
          kind: "websocket",
          signature: "WS::ws://localhost:8080/close-exp",
          url: "ws://localhost:8080/close-exp",
          events: [
            { seq: 0, type: "close", offsetMs: 0, code: 1006, reason: "drop", wasClean: false }
          ]
        }
      ]
    });
    let lastBareWs: BareMockWS | null = null;
    const captureBareWs = (instance: BareMockWS) => {
      lastBareWs = instance;
    };
    class BareMockWS extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSING = 2;
      static readonly CLOSED = 3;
      readyState = 1;
      protocol = "";
      extensions = "";
      binaryType: BinaryType = "blob";
      constructor() {
        super();
        captureBareWs(this);
      }
      send() {}
      close() {
        this.readyState = 3;
      }
    }
    const origWs = window.WebSocket;
    window.WebSocket = BareMockWS as unknown as typeof WebSocket;
    try {
      const unWs = installWebSocketHarness(wsEdgeEngine);
      const closes: Array<{ code: number; reason: string; wasClean: boolean }> = [];
      const w1 = new WebSocket("ws://localhost:8080/close-def");
      w1.onclose = (ev) => closes.push({ code: ev.code, reason: ev.reason, wasClean: ev.wasClean });
      const w2 = new WebSocket("ws://localhost:8080/close-exp");
      w2.onclose = (ev) => closes.push({ code: ev.code, reason: ev.reason, wasClean: ev.wasClean });
      await new Promise((r) => setTimeout(r, 25));
      expect(closes).toEqual([
        { code: 1000, reason: "", wasClean: true },
        { code: 1006, reason: "drop", wasClean: false }
      ]);
      // Open a missing WS (schedules miss timer) and uninstall immediately to clear activeTimers
      new WebSocket("ws://localhost:8080/never-recorded");
      unWs();

      // Record WS with empty protocol/extensions, open event, and server CloseEvent with code/reason
      const recWsEng = new MockReplayEngine({ mode: "record" });
      const unWsRec = installWebSocketHarness(recWsEng);
      const wRec = new WebSocket("ws://localhost:8080/bare-rec");
      lastBareWs!.dispatchEvent(new Event("open"));
      const [wsH] = recWsEng.getActiveConnections();
      await wsH.flush!();
      lastBareWs!.dispatchEvent(
        new CloseEvent("close", { code: 1001, reason: "bye", wasClean: true })
      );
      wRec.close();
      unWsRec();
    } finally {
      window.WebSocket = origWs;
    }

    // 4. SSE: recording non-string/undefined event data, calling record handle.close(), and uninstalling with pending miss timer
    let lastFakeEs: (EventTarget & { readyState: number; close: () => void }) | null = null;
    const captureFakeEs = (instance: EventTarget & { readyState: number; close: () => void }) => {
      lastFakeEs = instance;
    };
    class BareMockES extends EventTarget {
      static readonly CONNECTING = 0;
      static readonly OPEN = 1;
      static readonly CLOSED = 2;
      readyState = 1;
      withCredentials = false;
      url: string;
      constructor(url: string | URL) {
        super();
        this.url = String(url);
        captureFakeEs(this);
      }
      close() {
        this.readyState = 2;
      }
    }
    const origEs = window.EventSource;
    window.EventSource = BareMockES as unknown as typeof EventSource;
    try {
      const sseRecEng = new MockReplayEngine({ mode: "record" });
      const unSseRec = installSSEHarness(sseRecEng);
      new EventSource("http://localhost:3000/non-str");
      lastFakeEs!.dispatchEvent(new MessageEvent("message", { data: 123 }));
      const undefEv = new Event("message") as Event & { data?: unknown; lastEventId?: unknown };
      lastFakeEs!.dispatchEvent(undefEv);
      const [recHandle] = sseRecEng.getActiveConnections();
      // Server-side CLOSED error finalizes once; subsequent handle.stop() hits idempotent finalized guard
      lastFakeEs!.readyState = 2;
      lastFakeEs!.dispatchEvent(new Event("error"));
      recHandle.stop();
      recHandle.close();
      unSseRec();

      const sseMissEng = new MockReplayEngine({ mode: "replay" });
      const unSseMiss = installSSEHarness(sseMissEng);
      new EventSource("http://localhost:3000/pending-miss-timer");
      unSseMiss(); // clears pending miss timer in activeTimers
    } finally {
      window.EventSource = origEs;
    }
  });

  it("exercises every BrowserHarnessController method and passing an existing MockReplayEngine to installHarness", () => {
    const engine = new MockReplayEngine({ mode: "replay" });
    const ctrl = installHarness(engine);

    try {
      expect(ctrl.getMode()).toBe("replay");
      ctrl.setMode("record");
      expect(ctrl.getMode()).toBe("record");
      ctrl.loadFixtures([
        {
          signature: "GET::/x::null",
          recordedAt: "2026-01-01T00:00:00Z",
          request: { method: "GET", url: "/x", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { ok: 1 } }
        }
      ]);
      expect(ctrl.getFixtures()).toHaveLength(1);
      expect(ctrl.getFixtureSequence("GET::/x::null")).toHaveLength(1);
      expect(ctrl.hasFixture({ method: "GET", url: "/x" })).toBe(true);
      expect(ctrl.exportFixtures().fixtures).toHaveLength(1);
      ctrl.clearFixtures();
      expect(ctrl.getFixtures()).toHaveLength(0);
      ctrl.resetStats();

      const sess = ctrl.createSession("s1");
      expect(ctrl.getSession("s1")).toBe(sess);
      expect(ctrl.getActiveSession().id).toBe("default");
      expect(ctrl.getActiveSessionId()).toBe("default");
      ctrl.setActiveSession("s1");
      expect(ctrl.getScenario()).toBe("default");
      ctrl.setScenario("empty");
      expect(ctrl.listScenarios()).toContain("default");
      expect(ctrl.listSessions()).toContain("s1");
      expect(ctrl.resetSequence()).toBe(true);
      ctrl.resetAllSessions();
      expect(ctrl.deleteSession("s1")).toBe(true);

      ctrl.registerProtocol({
        name: "my-proto",
        detect: () => false,
        buildSignature: () => "X"
      });
      expect(ctrl.listProtocols()).toContain("my-proto");
      expect(ctrl.detectProtocol({ method: "GET", url: "/x" }).protocol).toBe("rest");
      expect(ctrl.explainMiss({ method: "GET", url: "/x" }).protocol).toBe("rest");

      ctrl.loadRealtimeSessions([
        { id: "r1", kind: "sse", signature: "SSE::/a", url: "/a", events: [] }
      ]);
      expect(ctrl.getRealtimeSessions()).toHaveLength(1);
      ctrl.setReplaySpeed(2);
      expect(ctrl.getRealtimeStats().activeConnections).toBe(0);
      ctrl.resetRealtime();
      ctrl.stopAllRealtime();
      ctrl.clearRealtimeSessions();
    } finally {
      ctrl.uninstall();
      ctrl.uninstall(); // idempotent second uninstall
    }
  });
});
