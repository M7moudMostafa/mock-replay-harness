// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { installHarness, installXHRHarness } from "../src/browser/index.js";
import type { FixtureEntry } from "../src/core/types.js";

const OriginalXHR = window.XMLHttpRequest;
const originalFetch = window.fetch;

afterEach(() => {
  window.XMLHttpRequest = OriginalXHR;
  window.fetch = originalFetch;
  vi.restoreAllMocks();
});

function createFakeNativeXHR(
  responder: (req: { method: string; url: string; body: unknown; headers: Record<string, string> }) => {
    status: number;
    statusText?: string;
    headers?: Record<string, string>;
    body: string;
  }
) {
  const sendSpy = vi.fn();

  class FakeXHR extends EventTarget {
    readyState = 0;
    status = 0;
    statusText = "";
    responseText = "";
    response: unknown = "";
    responseType: XMLHttpRequestResponseType = "";
    responseURL = "";
    timeout = 0;
    withCredentials = false;
    private _method = "GET";
    private _url = "";
    private _reqHeaders: Record<string, string> = {};
    private _resHeaders: Record<string, string> = {};

    open(method: string, url: string) {
      this._method = method;
      this._url = url;
      this.readyState = 1;
    }

    setRequestHeader(k: string, v: string) {
      this._reqHeaders[k.toLowerCase()] = v;
    }

    getResponseHeader(name: string) {
      return this._resHeaders[name.toLowerCase()] ?? null;
    }

    getAllResponseHeaders() {
      return Object.entries(this._resHeaders)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\r\n");
    }

    send(body?: unknown) {
      sendSpy({ method: this._method, url: this._url, body, headers: this._reqHeaders });
      const res = responder({
        method: this._method,
        url: this._url,
        body,
        headers: this._reqHeaders
      });
      this.status = res.status;
      this.statusText = res.statusText || "OK";
      this._resHeaders = res.headers || { "content-type": "application/json" };
      this.responseText = res.body;
      this.response = this.responseType === "json" ? JSON.parse(res.body) : res.body;
      this.responseURL = this._url;
      this.readyState = 4;
      setTimeout(() => {
        this.dispatchEvent(new Event("readystatechange"));
        this.dispatchEvent(new Event("load"));
        this.dispatchEvent(new Event("loadend"));
      }, 0);
    }

    abort() {
      this.readyState = 4;
    }
  }

  return { FakeXHR, sendSpy };
}

describe("XMLHttpRequest Interceptor", () => {
  it("records real XHR requests and replays them with ZERO real XHR calls", async () => {
    const recorded: FixtureEntry[] = [];

    const { FakeXHR, sendSpy } = createFakeNativeXHR(() => ({
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json", "x-source": "live-xhr" },
      body: JSON.stringify({ items: [1, 2, 3] })
    }));

    window.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;

    // 1. Record mode
    const uninstallRecord = installXHRHarness({
      mode: "record",
      onRecord: (entry) => {
        recorded.push(entry);
      }
    });

    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/xhr-items");
      xhr.setRequestHeader("Content-Type", "application/json");
      xhr.onload = () => {
        try {
          expect(xhr.status).toBe(200);
          expect(JSON.parse(xhr.responseText)).toEqual({ items: [1, 2, 3] });
          resolve();
        } catch (err) {
          reject(err);
        }
      };
      xhr.send(JSON.stringify({ filter: "active", timestamp: 123 }));
    });

    uninstallRecord();
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(recorded).toHaveLength(1);

    // 2. Replay mode with offline spy
    const offlineSendSpy = vi.fn();
    const { FakeXHR: OfflineXHR, sendSpy: offlineSpy } = createFakeNativeXHR(() => {
      offlineSendSpy();
      throw new Error("Real XHR must never be called in replay mode!");
    });
    window.XMLHttpRequest = OfflineXHR as unknown as typeof XMLHttpRequest;

    const uninstallReplay = installXHRHarness({
      mode: "replay",
      fixtures: recorded
    });

    try {
      const states: number[] = [];
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.responseType = "json";
        xhr.onreadystatechange = () => {
          states.push(xhr.readyState);
        };
        xhr.open("POST", "/api/xhr-items");
        xhr.onload = () => {
          try {
            expect(xhr.status).toBe(200);
            expect(xhr.response).toEqual({ items: [1, 2, 3] });
            expect(xhr.getResponseHeader("x-mock-replay-harness")).toBe("hit");
            expect(xhr.getAllResponseHeaders()).toContain("x-mock-replay-harness: hit");
            resolve();
          } catch (err) {
            reject(err);
          }
        };
        xhr.send(JSON.stringify({ filter: "active", timestamp: 999 }));
      });

      expect(states).toEqual([1, 2, 3, 4]);
      expect(offlineSpy).toHaveBeenCalledTimes(0);
      expect(offlineSendSpy).toHaveBeenCalledTimes(0);
    } finally {
      uninstallReplay();
    }
  });

  it("dispatches error event without hitting backend on replay miss", async () => {
    const { FakeXHR, sendSpy } = createFakeNativeXHR(() => {
      throw new Error("Should not hit network");
    });
    window.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const uninstall = installXHRHarness({ mode: "replay", fixtures: [] });

    try {
      let errored = false;
      await new Promise<void>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", "/api/missing-xhr");
        xhr.onerror = () => {
          errored = true;
        };
        xhr.onloadend = () => {
          resolve();
        };
        xhr.send();
      });

      expect(errored).toBe(true);
      expect(sendSpy).toHaveBeenCalledTimes(0);
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      uninstall();
    }
  });

  it("installHarness coordinates both Fetch and XHR and restores both on uninstall", async () => {
    const fetchBefore = window.fetch;
    const xhrBefore = window.XMLHttpRequest;

    const controller = installHarness({
      mode: "replay",
      fixtures: [
        {
          signature: "GET::/api/dual::null",
          recordedAt: new Date().toISOString(),
          request: { method: "GET", url: "/api/dual", headers: {}, body: null },
          response: { status: 200, statusText: "OK", headers: {}, body: { ok: true } }
        }
      ]
    });

    try {
      const fetchRes = await window.fetch("/api/dual");
      expect(await fetchRes.json()).toEqual({ ok: true });

      const xhrData = await new Promise<unknown>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", "/api/dual");
        xhr.onload = () => resolve(JSON.parse(xhr.responseText));
        xhr.send();
      });
      expect(xhrData).toEqual({ ok: true });

      expect(controller.getStats().hits).toBe(2);
    } finally {
      controller.uninstall();
    }

    expect(window.fetch).toBe(fetchBefore);
    expect(window.XMLHttpRequest).toBe(xhrBefore);
  });
});
