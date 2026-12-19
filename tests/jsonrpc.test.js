// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockReplayEngine,
  MockReplayMissError,
  REDACTED_PLACEHOLDER,
  buildRequestSignature,
  createRequestMatcher
} from "../src/core/index.js";
import {
  adaptJsonRpcResponse,
  detectJsonRpcRequest,
  isJsonRpcRequestObject
} from "../src/core/protocols/jsonrpc.js";
import { installFetchHarness, installXHRHarness } from "../src/browser/index.js";

const originalFetch = window.fetch;
const OriginalXHR = window.XMLHttpRequest;

afterEach(() => {
  window.fetch = originalFetch;
  window.XMLHttpRequest = OriginalXHR;
  vi.restoreAllMocks();
});

describe("JSON-RPC 2.0 Protocol Support (v3.0.0)", () => {
  it("detects valid single, notification, and batch JSON-RPC 2.0 payloads and rejects malformed ones", () => {
    expect(isJsonRpcRequestObject({ jsonrpc: "2.0", method: "ping", id: 1 })).toBe(true);
    expect(isJsonRpcRequestObject({ jsonrpc: "2.0", method: "notify", params: [1, 2] })).toBe(true);
    expect(isJsonRpcRequestObject({ jsonrpc: "2.0", method: "ping", id: 0 })).toBe(true);
    expect(isJsonRpcRequestObject({ jsonrpc: "2.0", method: "ping", id: null })).toBe(true);

    // Malformed / non-JSON-RPC 2.0
    expect(isJsonRpcRequestObject(null)).toBe(false);
    expect(isJsonRpcRequestObject({ jsonrpc: "1.0", method: "ping", id: 1 })).toBe(false);
    expect(isJsonRpcRequestObject({ jsonrpc: "2.0", method: "", id: 1 })).toBe(false);
    expect(isJsonRpcRequestObject({ jsonrpc: "2.0", method: 123, id: 1 })).toBe(false);
    expect(isJsonRpcRequestObject({ jsonrpc: "2.0", method: "ping", params: "invalid" })).toBe(false);
    expect(isJsonRpcRequestObject({ jsonrpc: "2.0", method: "ping", id: { nested: 1 } })).toBe(false);

    expect(detectJsonRpcRequest({ method: "POST", url: "/rpc", body: [] }).matched).toBe(false);
    expect(
      detectJsonRpcRequest({
        method: "POST",
        url: "/rpc",
        body: [{ jsonrpc: "2.0", method: "a", id: 1 }, { notRpc: true }]
      }).matched
    ).toBe(false);
    expect(
      detectJsonRpcRequest({
        method: "POST",
        url: "/rpc",
        body: "not-json{"
      }).matched
    ).toBe(false);
  });

  it("matches JSON-RPC requests by method and normalized params while ignoring dynamic IDs", () => {
    const sig1 = buildRequestSignature({
      method: "POST",
      url: "/rpc",
      body: { jsonrpc: "2.0", method: "getDeviceInfo", params: { b: 2, a: 1 }, id: 1 }
    });
    const sig2 = buildRequestSignature({
      method: "POST",
      url: "/rpc",
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "getDeviceInfo",
        params: { a: 1, b: 2 },
        id: "req-uuid-999"
      })
    });
    const sigOtherMethod = buildRequestSignature({
      method: "POST",
      url: "/rpc",
      body: { jsonrpc: "2.0", method: "getNetworkInfo", params: { a: 1, b: 2 }, id: 1 }
    });
    const sigOtherParams = buildRequestSignature({
      method: "POST",
      url: "/rpc",
      body: { jsonrpc: "2.0", method: "getDeviceInfo", params: { a: 1, b: 3 }, id: 1 }
    });
    const sigNotification = buildRequestSignature({
      method: "POST",
      url: "/rpc",
      body: { jsonrpc: "2.0", method: "getDeviceInfo", params: { a: 1, b: 2 } }
    });

    expect(sig1).toBe(sig2);
    expect(sig1).not.toBe(sigOtherMethod);
    expect(sig1).not.toBe(sigOtherParams);
    expect(sig1).not.toBe(sigNotification);
  });

  it("supports opting into strict ID matching via protocols.jsonRpc.ignoreId: false", () => {
    const matcher = createRequestMatcher({
      protocols: { jsonRpc: { ignoreId: false } }
    });
    const sig1 = matcher.computeSignature({
      method: "POST",
      url: "/rpc",
      body: { jsonrpc: "2.0", method: "getDeviceInfo", id: 1 }
    });
    const sig2 = matcher.computeSignature({
      method: "POST",
      url: "/rpc",
      body: { jsonrpc: "2.0", method: "getDeviceInfo", id: 2 }
    });
    expect(sig1).not.toBe(sig2);
  });

  it("records and replays multiple JSON-RPC methods on the same endpoint with dynamic ID syncing and errors", async () => {
    const recorded = [];
    const liveBackend = vi.fn(async (_input, init) => {
      const payload = JSON.parse(init.body);
      if (payload.method === "getDeviceInfo") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            result: { model: "TV-4K", firmware: "3.2.0", deviceId: payload.params.deviceId },
            id: payload.id
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (payload.method === "failingMethod") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32602, message: "Invalid params", data: { field: "pin" } },
            id: payload.id
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (payload.method === "logAnalytics" && !("id" in payload)) {
        return new Response(null, { status: 204, statusText: "No Content" });
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          error: { code: -32601, message: "Method not found" },
          id: payload.id ?? null
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    window.fetch = liveBackend;

    const uninstallRecord = installFetchHarness({
      mode: "record",
      onRecord: (entry) => recorded.push(entry)
    });

    try {
      const r1 = await (
        await window.fetch("http://localhost:3000/rpc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "getDeviceInfo",
            params: { deviceId: "dev-1" },
            id: 1
          })
        })
      ).json();
      expect(r1).toEqual({
        jsonrpc: "2.0",
        result: { model: "TV-4K", firmware: "3.2.0", deviceId: "dev-1" },
        id: 1
      });

      const r2 = await (
        await window.fetch("http://localhost:3000/rpc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "failingMethod",
            params: { pin: "0000" },
            id: 2
          })
        })
      ).json();
      expect(r2.error.code).toBe(-32602);
      expect(r2.id).toBe(2);

      // Notification (no id)
      const r3 = await window.fetch("http://localhost:3000/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "logAnalytics",
          params: { screen: "home" }
        })
      });
      expect(r3.status).toBe(204);
    } finally {
      uninstallRecord();
    }

    expect(liveBackend).toHaveBeenCalledTimes(3);
    expect(recorded).toHaveLength(3);
    expect(recorded[0].protocol).toBe("json-rpc");
    expect(recorded[0].protocolMeta.rpcMethod).toBe("getDeviceInfo");

    // Replay completely offline with DIFFERENT request IDs (string, 0, number)
    const offlineSpy = vi.fn(() => {
      throw new Error("Offline — live backend must never be called!");
    });
    window.fetch = offlineSpy;

    const uninstallReplay = installFetchHarness({
      mode: "replay",
      fixtures: recorded
    });

    try {
      const rep1 = await (
        await window.fetch("http://localhost:3000/rpc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "getDeviceInfo",
            params: { deviceId: "dev-1" },
            id: "dynamic-req-42"
          })
        })
      ).json();
      expect(rep1).toEqual({
        jsonrpc: "2.0",
        result: { model: "TV-4K", firmware: "3.2.0", deviceId: "dev-1" },
        id: "dynamic-req-42"
      });

      // Falsy id: 0 must be preserved accurately
      const repZero = await (
        await window.fetch("http://localhost:3000/rpc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "getDeviceInfo",
            params: { deviceId: "dev-1" },
            id: 0
          })
        })
      ).json();
      expect(repZero.id).toBe(0);

      // Error response preserves error payload AND syncs new dynamic ID
      const repErr = await (
        await window.fetch("http://localhost:3000/rpc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "failingMethod",
            params: { pin: "0000" },
            id: 777
          })
        })
      ).json();
      expect(repErr).toEqual({
        jsonrpc: "2.0",
        error: { code: -32602, message: "Invalid params", data: { field: "pin" } },
        id: 777
      });

      // Notification replays cleanly with 204
      const repNotify = await window.fetch("http://localhost:3000/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "logAnalytics",
          params: { screen: "home" }
        })
      });
      expect(repNotify.status).toBe(204);

      // Stored fixture must NOT have been mutated by ID syncing
      expect(recorded[0].response.body.id).toBe(1);
      expect(offlineSpy).toHaveBeenCalledTimes(0);
    } finally {
      uninstallReplay();
    }
  });

  it("handles JSON-RPC batch requests (including out-of-order responses, notifications, and individual fallback)", async () => {
    const engine = new MockReplayEngine({ mode: "record" });

    // Record a batch where server responds out-of-order and omits notification reply
    const batchReq = {
      method: "POST",
      url: "/rpc",
      body: [
        { jsonrpc: "2.0", method: "add", params: [2, 3], id: "a1" },
        { jsonrpc: "2.0", method: "notify", params: { ev: "ping" } },
        { jsonrpc: "2.0", method: "mul", params: [4, 5], id: "b2" }
      ]
    };
    await engine.record(batchReq, {
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: [
        { jsonrpc: "2.0", result: 20, id: "b2" },
        { jsonrpc: "2.0", result: 5, id: "a1" }
      ]
    });

    engine.setMode("replay");

    // Replay same batch with brand-new IDs -> out-of-order ID mapping still matches accurately!
    const batchMatch = engine.findMatch({
      method: "POST",
      url: "/rpc",
      body: [
        { jsonrpc: "2.0", method: "add", params: [2, 3], id: 100 },
        { jsonrpc: "2.0", method: "notify", params: { ev: "ping" } },
        { jsonrpc: "2.0", method: "mul", params: [4, 5], id: 200 }
      ]
    });

    expect(batchMatch.entry).not.toBeNull();
    expect(batchMatch.entry.response.body).toEqual([
      { jsonrpc: "2.0", result: 20, id: 200 },
      { jsonrpc: "2.0", result: 5, id: 100 }
    ]);

    // Test batch fallback from individually recorded fixtures
    const fallbackEngine = new MockReplayEngine({ mode: "record" });
    await fallbackEngine.record(
      { method: "POST", url: "/rpc", body: { jsonrpc: "2.0", method: "ping", id: 1 } },
      { status: 200, headers: {}, body: { jsonrpc: "2.0", result: "pong-1", id: 1 } }
    );
    await fallbackEngine.record(
      { method: "POST", url: "/rpc", body: { jsonrpc: "2.0", method: "ping", id: 2 } },
      { status: 200, headers: {}, body: { jsonrpc: "2.0", result: "pong-2", id: 2 } }
    );
    await fallbackEngine.record(
      { method: "POST", url: "/rpc", body: { jsonrpc: "2.0", method: "version", id: 3 } },
      { status: 200, headers: {}, body: { jsonrpc: "2.0", result: "3.0.0", id: 3 } }
    );
    fallbackEngine.setMode("replay");

    // Partial miss batch MUST NOT advance `ping`'s sequence cursor!
    const missBatch = fallbackEngine.findMatch({
      method: "POST",
      url: "/rpc",
      body: [
        { jsonrpc: "2.0", method: "ping", id: 10 },
        { jsonrpc: "2.0", method: "nonExistent", id: 11 }
      ]
    });
    expect(missBatch.entry).toBeNull();

    // Now valid batch composed from individual fixtures -> starts at pong-1!
    const okBatch = fallbackEngine.findMatch({
      method: "POST",
      url: "/rpc",
      body: [
        { jsonrpc: "2.0", method: "ping", id: 50 },
        { jsonrpc: "2.0", method: "version", id: 51 }
      ]
    });
    expect(okBatch.entry).not.toBeNull();
    expect(okBatch.entry.response.body).toEqual([
      { jsonrpc: "2.0", result: "pong-1", id: 50 },
      { jsonrpc: "2.0", result: "3.0.0", id: 51 }
    ]);
  });

  it("sanitizes secrets in JSON-RPC params/results and works over XMLHttpRequest", async () => {
    const engine = new MockReplayEngine({ mode: "record" });
    const entry = await engine.record(
      {
        method: "POST",
        url: "/rpc",
        body: {
          jsonrpc: "2.0",
          method: "authenticate",
          params: { username: "ada", password: "rpc-secret-password" },
          id: 1
        }
      },
      {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: {
          jsonrpc: "2.0",
          result: { ok: true, accessToken: "rpc-secret-token" },
          id: 1
        }
      }
    );

    expect(entry.request.body.params.password).toBe(REDACTED_PLACEHOLDER);
    expect(entry.response.body.result.accessToken).toBe(REDACTED_PLACEHOLDER);
    expect(JSON.stringify(entry)).not.toContain("rpc-secret-password");
    expect(JSON.stringify(entry)).not.toContain("rpc-secret-token");

    engine.setMode("replay");
    const uninstallXhr = installXHRHarness(engine);

    try {
      const xhrResult = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/rpc");
        xhr.setRequestHeader("Content-Type", "application/json");
        xhr.onload = () => resolve(JSON.parse(xhr.responseText));
        xhr.onerror = () => reject(new Error("XHR replay failed"));
        xhr.send(
          JSON.stringify({
            jsonrpc: "2.0",
            method: "authenticate",
            params: { username: "ada", password: "different-password-sanitized" },
            id: "xhr-99"
          })
        );
      });

      expect(xhrResult).toEqual({
        jsonrpc: "2.0",
        result: { ok: true, accessToken: REDACTED_PLACEHOLDER },
        id: "xhr-99"
      });
    } finally {
      uninstallXhr();
    }
  });

  it("allows disabling JSON-RPC support cleanly so requests fall back to REST matching", () => {
    const matcher = createRequestMatcher({
      protocols: { jsonRpc: false }
    });
    const req1 = {
      method: "POST",
      url: "/rpc",
      body: { jsonrpc: "2.0", method: "getDeviceInfo", id: 1 }
    };
    const req2 = {
      method: "POST",
      url: "/rpc",
      body: { jsonrpc: "2.0", method: "getDeviceInfo", id: 2 }
    };

    expect(matcher.detectProtocol(req1).protocol).toBe("rest");
    // In REST mode, different `id` fields produce different signatures
    expect(matcher.computeSignature(req1)).not.toBe(matcher.computeSignature(req2));
  });

  it("handles HTTP 200 with empty JSON body on JSON-RPC notification without stream-consumed error", async () => {
    window.fetch = vi.fn(async () => {
      return new Response("", {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    const recorded = [];
    const uninstall = installFetchHarness({
      mode: "record",
      onRecord: (e) => recorded.push(e)
    });

    try {
      const res = await window.fetch("http://localhost:3000/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "heartbeat" })
      });
      expect(res.status).toBe(200);
      expect(recorded).toHaveLength(1);
      expect(recorded[0].response.body).toBe("");
    } finally {
      uninstall();
    }
  });

  it("throws MockReplayMissError with JSON-RPC diagnostic hint on unrecorded RPC method", async () => {
    const engine = new MockReplayEngine({ mode: "record" });
    await engine.record(
      {
        method: "POST",
        url: "http://localhost:3000/rpc",
        body: { jsonrpc: "2.0", method: "getDeviceInfo", params: { id: 1 }, id: 1 }
      },
      {
        status: 200,
        headers: {},
        body: { jsonrpc: "2.0", result: { ok: true }, id: 1 }
      }
    );
    engine.setMode("replay");

    window.fetch = vi.fn(() => {
      throw new Error("Offline");
    });

    const uninstall = installFetchHarness(engine);
    try {
      let caught = null;
      try {
        await window.fetch("http://localhost:3000/rpc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", method: "getDeviceInfo", params: { id: 2 }, id: 5 })
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(MockReplayMissError);
      expect(caught.protocol).toBe("json-rpc");
      expect(caught.message).toContain("getDeviceInfo");
      expect(caught.message).toContain("different params");
    } finally {
      uninstall();
    }
  });

  it("leaves non-JSON-RPC responses untouched in adaptJsonRpcResponse", () => {
    const entry = {
      request: { method: "POST", url: "/rpc", body: { jsonrpc: "2.0", method: "a", id: 1 } },
      response: { status: 200, body: "plain text" }
    };
    expect(adaptJsonRpcResponse(entry, entry.request)).toBe(entry);
  });
});
