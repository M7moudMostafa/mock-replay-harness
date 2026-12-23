import { EventEmitter } from "node:events";
import fs from "node:fs";
import http, { type ClientRequest, type IncomingMessage } from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockReplayEngine,
  MockReplayMissError,
  MockReplaySequenceExhaustedError,
  MockReplayStrictError,
  type RealtimeSessionRecord
} from "../src/core/index.js";
import {
  createNodeFetchEventSourceClass,
  createNodeReplayWebSocketClass,
  installNodeHttpHarness,
  installServerHarness,
  parseNodeHttpArgs,
  replayRealtimeInNode
} from "../src/server/index.js";

const origFetch = globalThis.fetch;
const origWS = globalThis.WebSocket;
const origES = globalThis.EventSource;
const origHttpReq = http.request;
const origHttpGet = http.get;
const origHttpsReq = https.request;
const origHttpsGet = https.get;
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-node-env-"));
  tempDirs.push(dir);
  return dir;
}

function readStream(stream: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    stream.on("data", (chunk: Buffer | string) => {
      data += chunk.toString();
    });
    stream.on("end", () => resolve(data));
    stream.on("error", reject);
  });
}

afterEach(() => {
  globalThis.fetch = origFetch;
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
  http.request = origHttpReq;
  http.get = origHttpGet;
  https.request = origHttpsReq;
  https.get = origHttpsGet;
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Node.js Environment Support — node:http & node:https Harness", () => {
  it("parses all Node.js http/https argument overloads and header formats", () => {
    const cb = () => {};
    expect(parseNodeHttpArgs("http:", "http://example.com/a?x=1", cb)).toMatchObject({
      url: "http://example.com/a?x=1",
      method: "GET",
      protocol: "http:",
      callback: cb
    });
    expect(
      parseNodeHttpArgs("http:", "https://api.example.com:8443/v1", { method: "post" }, cb)
    ).toMatchObject({
      url: "https://api.example.com:8443/v1",
      method: "POST",
      protocol: "https:"
    });
    expect(parseNodeHttpArgs("http:", new URL("http://localhost:3000/ping"), cb)).toMatchObject({
      url: "http://localhost:3000/ping",
      callback: cb
    });
    expect(
      parseNodeHttpArgs("http:", new URL("https://secure.test/data"), {
        headers: ["X-One", "1", "X-Two", "2"]
      })
    ).toMatchObject({
      headers: { "x-one": "1", "x-two": "2" },
      protocol: "https:"
    });
    expect(
      parseNodeHttpArgs(
        "https:",
        {
          hostname: "service.local",
          port: 443,
          path: "items",
          headers: { "X-Multi": ["a", "b"], "X-Skip": undefined, "X-Num": 7 }
        },
        cb
      )
    ).toMatchObject({
      url: "https://service.local/items",
      headers: { "x-multi": "a, b", "x-num": "7" },
      callback: cb
    });
    expect(
      parseNodeHttpArgs("http:", {
        host: "local:9000",
        port: 9000
      })
    ).toMatchObject({
      url: "http://local:9000/"
    });
    expect(parseNodeHttpArgs("http:", { port: 8080 })).toMatchObject({
      url: "http://localhost:8080/"
    });
    expect(parseNodeHttpArgs("http:", { protocol: "https:", hostname: "h" })).toMatchObject({
      url: "https://h/",
      protocol: "https:"
    });
  });

  it("replays REST, JSON-RPC 2.0, and GraphQL over http/https with strict mode, delays, abort, and destroy", async () => {
    const engine = new MockReplayEngine({
      mode: "replay",
      replayDelayMs: 5,
      fixtures: [
        {
          signature: "GET::http://api.local/users::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "http://api.local/users", headers: {}, body: null },
          response: {
            status: 200,
            statusText: "OK",
            headers: { "content-length": "999", "x-custom": "yes" },
            body: { users: ["Ada"] }
          }
        },
        {
          signature: "GET::https://api.local/text::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "https://api.local/text", headers: {}, body: null },
          response: { status: 200, headers: {}, body: "hello-text" }
        },
        {
          signature: "DELETE::https://api.local/item::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "DELETE", url: "https://api.local/item", headers: {}, body: null },
          response: { status: 204, headers: {}, body: null }
        },
        {
          signature: "GET::http://api.local/empty::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "http://api.local/empty", headers: {}, body: null },
          response: { status: 200, headers: {}, body: null }
        },
        {
          signature: "JSONRPC::POST::https://api.local/rpc::ping::null",
          protocol: "json-rpc",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: {
            method: "POST",
            url: "https://api.local/rpc",
            headers: {},
            body: { jsonrpc: "2.0", method: "ping", id: 1 }
          },
          response: {
            status: 200,
            headers: { "content-type": "application/json" },
            body: { jsonrpc: "2.0", result: "pong", id: 1 }
          }
        },
        {
          signature: "GET::http://api.local/bad-json::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "http://api.local/bad-json", headers: {}, body: null },
          response: {
            status: 200,
            headers: { "content-type": "application/json" },
            body: "{broken"
          }
        },
        {
          signature: "GET::http://api.local/zero-status::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "http://api.local/zero-status", headers: {}, body: null },
          response: { status: 0, headers: {}, body: "ok" }
        }
      ]
    });

    const uninstall = installNodeHttpHarness(engine);
    try {
      // 1. http.get replay (JSON body + header stripping)
      const usersData = await new Promise<{ status?: number; hit?: string; body: string }>(
        (resolve, reject) => {
          http
            .get("http://api.local/users", (res) => {
              void readStream(res).then((body) =>
                resolve({
                  status: res.statusCode,
                  hit: String(res.headers["x-mock-replay-harness"]),
                  body
                })
              );
            })
            .on("error", reject);
        }
      );
      expect(usersData.status).toBe(200);
      expect(usersData.hit).toBe("hit");
      expect(JSON.parse(usersData.body)).toEqual({ users: ["Ada"] });

      // 2. https.get text body + 204 null body + 200 null body + status 0 fallback
      const textBody = await new Promise<string>((resolve, reject) => {
        https
          .get("https://api.local/text", (res) => void readStream(res).then(resolve))
          .on("error", reject);
      });
      expect(textBody).toBe("hello-text");

      const empty204 = await new Promise<string>((resolve, reject) => {
        const req = https.request("https://api.local/item", { method: "DELETE" }, (res) => {
          expect(res.statusCode).toBe(204);
          void readStream(res).then(resolve);
        });
        req.on("error", reject);
        req.end();
      });
      expect(empty204).toBe("");

      const empty200 = await new Promise<string>((resolve, reject) => {
        http
          .get("http://api.local/empty", (res) => void readStream(res).then(resolve))
          .on("error", reject);
      });
      expect(empty200).toBe("");

      const zeroStatus = await new Promise<number | undefined>((resolve, reject) => {
        http
          .get("http://api.local/zero-status", (res) => {
            void readStream(res).then(() => resolve(res.statusCode));
          })
          .on("error", reject);
      });
      expect(zeroStatus).toBe(200);

      // 3. https.request JSON-RPC POST with write/end/headers/setTimeout/flushHeaders/duplicate end
      const rpcRes = await new Promise<string>((resolve, reject) => {
        const req = https.request("https://api.local/rpc", { method: "POST" }, (res) => {
          void readStream(res).then(resolve);
        });
        req.setHeader("Content-Type", "application/json");
        req.setHeader("X-Tags", ["a", "b"]);
        expect(req.getHeader("content-type")).toBe("application/json");
        expect(req.getHeaders()["x-tags"]).toBe("a, b");
        req.removeHeader("X-Tags");
        req.flushHeaders();
        req.setTimeout(500, () => {});
        req.setTimeout(500);
        let writeCbCalled = false;
        req.write(Buffer.from('{"jsonrpc":"2.0",'), () => {
          writeCbCalled = true;
        });
        expect(writeCbCalled).toBe(true);
        let endCbCalled = false;
        req.end('"method":"ping","id":42}', "utf-8", () => {
          endCbCalled = true;
        });
        expect(endCbCalled).toBe(true);
        expect(req.writableEnded).toBe(true);
        req.end(); // idempotent
        req.on("error", reject);
      });
      expect(JSON.parse(rpcRes)).toEqual({ jsonrpc: "2.0", result: "pong", id: 42 });

      // 4. Write string with/without encoding, Buffer end, string end without encoding, options without path, and writableFinished
      await new Promise<void>((resolve) => {
        const req = http.request({ hostname: "api.local" });
        expect(req.path).toBe("/");
        req.on("error", () => resolve());
        req.write("abc");
        req.end("def");
      });
      await new Promise<void>((resolve, reject) => {
        const req = http.request("http://api.local/users", (res) => {
          expect(req.writableFinished).toBe(true);
          void readStream(res).then(() => resolve());
        });
        req.write("", "utf-8");
        req.end(() => {});
        req.on("error", reject);
      });
      await new Promise<void>((resolve, reject) => {
        const req = https.request("https://api.local/rpc", { method: "POST" }, (res) => {
          void readStream(res).then(() => resolve());
        });
        req.end(Buffer.from('{"jsonrpc":"2.0","method":"ping","id":7}'), () => {});
        req.on("error", reject);
      });

      // Keep one delayed replay pending so uninstall() exercises active timer cleanup
      engine.setMode("replay");
      engine.resetAllSessions();
      http.get("http://api.local/users").on("error", () => {});

      // 5. Abort & destroy before replay timer fires
      const abortReq = http.get("http://api.local/users");
      let abortedEvent = false;
      abortReq.on("abort", () => {
        abortedEvent = true;
      });
      abortReq.abort();
      expect(abortedEvent).toBe(true);
      expect(abortReq.aborted).toBe(true);

      const destroyReq = http.get("http://api.local/users");
      const destroyedErrors: Error[] = [];
      destroyReq.on("error", (e) => {
        destroyedErrors.push(e);
      });
      destroyReq.destroy(new Error("manual-destroy"));
      expect(destroyReq.destroyed).toBe(true);
      expect(destroyedErrors[0]?.message).toBe("manual-destroy");

      // 6. Replay miss & sequence exhausted errors in replay mode
      const missErr = await new Promise<Error>((resolve) => {
        http.get("http://api.local/nope").on("error", resolve);
      });
      expect(missErr).toBeInstanceOf(MockReplayMissError);

      // 7. Strict mode violations: response-mismatch, missing-fixture, sequence-exhausted, passthrough-blocked
      engine.setMode("strict");
      engine.resetAllSessions();
      const badJsonErr = await new Promise<Error>((resolve) => {
        http.get("http://api.local/bad-json").on("error", resolve);
      });
      expect(badJsonErr).toBeInstanceOf(MockReplayStrictError);

      const strictMissErr = await new Promise<Error>((resolve) => {
        http.get("http://api.local/strict-missing").on("error", resolve);
      });
      expect(strictMissErr).toBeInstanceOf(MockReplayStrictError);

      // Consume once then trigger strict sequence-exhausted
      await new Promise<void>((resolve, reject) => {
        http
          .get("http://api.local/users", (res) => void readStream(res).then(() => resolve()))
          .on("error", reject);
      });
      const strictExhErr = await new Promise<Error>((resolve) => {
        http.get("http://api.local/users").on("error", resolve);
      });
      expect(strictExhErr).toBeInstanceOf(MockReplayStrictError);
      expect((strictExhErr as MockReplayStrictError).kind).toBe("sequence-exhausted");

      // Leave one delayed replay pending so uninstall() exercises active timer cleanup
      engine.setMode("replay");
      engine.resetAllSessions();
      http.get("http://api.local/users").on("error", () => {});
    } finally {
      uninstall();
      uninstall(); // idempotent
    }

    // Strict passthrough-blocked & replay sequence-exhausted
    const strictBlockedUninstall = installNodeHttpHarness({
      mode: "strict",
      include: ["http://allowed.local"],
      strict: { blockPassthrough: true }
    });
    try {
      const blockedErr = await new Promise<Error>((resolve) => {
        http.get("http://blocked.local/x").on("error", resolve);
      });
      expect(blockedErr).toBeInstanceOf(MockReplayStrictError);
      expect((blockedErr as MockReplayStrictError).kind).toBe("passthrough-blocked");
    } finally {
      strictBlockedUninstall();
    }

    const seqExhReplayUninstall = installNodeHttpHarness({
      mode: "replay",
      sequencing: { onExhausted: "error" },
      fixtures: [
        {
          signature: "GET::http://seq.local/a::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "http://seq.local/a", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { ok: 1 } }
        }
      ]
    });
    try {
      await new Promise<void>((resolve, reject) => {
        http
          .get("http://seq.local/a", (res) => void readStream(res).then(() => resolve()))
          .on("error", reject);
      });
      const exhErr = await new Promise<Error>((resolve) => {
        http.get("http://seq.local/a").on("error", resolve);
      });
      expect(exhErr).toBeInstanceOf(MockReplaySequenceExhaustedError);
    } finally {
      seqExhReplayUninstall();
    }
  });

  it("records live responses and handles passthrough, stream errors, and cleanup over mocked node:http/https", async () => {
    let nextStubSpec: {
      status?: number;
      statusMessage?: string;
      headers?: Record<string, string>;
      chunks?: Array<string | Buffer>;
      emitReqError?: Error;
      emitResError?: Error;
    } = {};

    const createFakeTransport = () =>
      vi.fn((_opts: unknown, cb?: (res: IncomingMessage) => void) => {
        const fakeReq = new EventEmitter() as ClientRequest;
        const written: Buffer[] = [];
        fakeReq.write = ((chunk: Buffer) => {
          written.push(Buffer.from(chunk));
          return true;
        }) as ClientRequest["write"];
        fakeReq.destroy = (err?: Error) => {
          if (err) fakeReq.emit("error", err);
          return fakeReq;
        };
        fakeReq.end = (() => {
          const spec = { ...nextStubSpec };
          setTimeout(() => {
            if (spec.emitReqError) {
              fakeReq.emit("error", spec.emitReqError);
              fakeReq.emit("close");
              return;
            }
            const res = new Readable({ read() {} }) as unknown as IncomingMessage;
            res.statusCode = spec.status;
            res.statusMessage = spec.statusMessage ?? "";
            res.headers = spec.headers ?? {};
            res.rawHeaders = [];
            res.httpVersion = "1.1";
            cb?.(res);
            for (const c of spec.chunks ?? []) {
              res.emit("data", c);
            }
            if (spec.emitResError) {
              res.emit("error", spec.emitResError);
            } else {
              res.emit("end");
            }
            fakeReq.emit("close");
          }, 0);
          return fakeReq;
        }) as ClientRequest["end"];
        return fakeReq;
      });

    const fakeHttpTransport = createFakeTransport();
    const fakeHttpsTransport = createFakeTransport();
    (http as unknown as { request: unknown }).request = fakeHttpTransport;
    (https as unknown as { request: unknown }).request = fakeHttpsTransport;

    let failRecordMode: "none" | "error" | "string" = "none";
    const engine = new MockReplayEngine({
      mode: "record",
      include: ["http://rec.local", "https://rec.local"],
      onRecord: () => {
        if (failRecordMode === "error") {
          failRecordMode = "none";
          throw new Error("disk error");
        }
        if (failRecordMode === "string") {
          failRecordMode = "none";
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- intentionally tests non-Error throw
          throw "string-disk-error";
        }
      }
    });

    const uninstall = installNodeHttpHarness(engine);
    try {
      // 1. Record JSON response over HTTP (with string chunk)
      nextStubSpec = {
        status: 200,
        statusMessage: "OK",
        headers: { "content-type": "application/json" },
        chunks: ['{"hello":"node"}']
      };
      const jsonOut = await new Promise<string>((resolve, reject) => {
        const req = http.request("http://rec.local/json", { method: "POST" }, (res) => {
          void readStream(res).then(resolve);
        });
        req.write(Buffer.from('{"a":1}'));
        req.end();
        req.on("error", reject);
      });
      expect(JSON.parse(jsonOut)).toEqual({ hello: "node" });
      expect(engine.getFixtures()).toHaveLength(1);

      // 2. Record invalid JSON, plain text, and 204 null-body over HTTPS
      nextStubSpec = {
        status: 200,
        headers: { "content-type": "application/problem+json" },
        chunks: [Buffer.from("{not-json")]
      };
      await new Promise<void>((resolve, reject) => {
        https
          .get("https://rec.local/bad-json", (res) => void readStream(res).then(() => resolve()))
          .on("error", reject);
      });

      nextStubSpec = {
        headers: { "content-type": "text/plain" },
        chunks: [Buffer.from("plain")]
      };
      await new Promise<void>((resolve, reject) => {
        https
          .get("https://rec.local/plain", (res) => void readStream(res).then(() => resolve()))
          .on("error", reject);
      });

      nextStubSpec = { status: 204, headers: {}, chunks: [] };
      await new Promise<void>((resolve, reject) => {
        https
          .get("https://rec.local/no-content", (res) => void readStream(res).then(() => resolve()))
          .on("error", reject);
      });

      // 3. Record failure warning catch (Error & non-Error)
      failRecordMode = "error";
      nextStubSpec = { status: 200, headers: {}, chunks: ["ok"] };
      await new Promise<void>((resolve, reject) => {
        http
          .get("http://rec.local/warn", (res) => void readStream(res).then(() => resolve()))
          .on("error", reject);
      });
      failRecordMode = "string";
      await new Promise<void>((resolve, reject) => {
        http
          .get("http://rec.local/warn-str", (res) => void readStream(res).then(() => resolve()))
          .on("error", reject);
      });

      // 4. Excluded URL passthrough + passthrough mode
      nextStubSpec = { status: 200, headers: {}, chunks: ["pass"] };
      const passOut = await new Promise<string>((resolve, reject) => {
        http
          .get("http://other.local/skip", (res) => void readStream(res).then(resolve))
          .on("error", reject);
      });
      expect(passOut).toBe("pass");

      engine.setMode("passthrough");
      const passModeOut = await new Promise<string>((resolve, reject) => {
        http
          .get("http://rec.local/pass", (res) => void readStream(res).then(resolve))
          .on("error", reject);
      });
      expect(passModeOut).toBe("pass");
      engine.setMode("record");

      // 5. Real request error & real response error forwarding
      nextStubSpec = { emitReqError: new Error("ECONNREFUSED") };
      const reqErr = await new Promise<Error>((resolve) => {
        http.get("http://rec.local/fail").on("error", resolve);
      });
      expect(reqErr.message).toBe("ECONNREFUSED");

      nextStubSpec = { status: 200, chunks: ["part"], emitResError: new Error("stream-cut") };
      const resErr = await new Promise<Error>((resolve) => {
        http.get("http://rec.local/res-fail", (res) => {
          res.on("error", resolve);
          res.resume();
        });
      });
      expect(resErr.message).toBe("stream-cut");

      // 6. Abort & destroy forwarded to active realReq
      nextStubSpec = { status: 200, chunks: ["delayed"] };
      const rAbort = http.get("http://rec.local/abort-live");
      rAbort.abort();
      const rDestroy = http.get("http://rec.local/destroy-live");
      rDestroy.destroy();
      await new Promise((r) => setTimeout(r, 15));

      // Default no-arg call works cleanly
      const bareUninstall = installNodeHttpHarness();
      bareUninstall();
    } finally {
      uninstall();
    }
  });
});

describe("Node.js Environment Support — Real-Time & Server Harness Without Browser Globals", () => {
  it("supports Node replay WebSocket stub, Node fetch-based EventSource, and programmatic replayRealtimeInNode()", async () => {
    const WsStub = createNodeReplayWebSocketClass();
    expect(() => new WsStub("ws://localhost/live")).toThrow(/Native WebSocket is not available/);

    // NodeFetchEventSourceClass: full SSE parsing, headers, open/message/named-event/error, close
    const encoder = new TextEncoder();
    const makeStream = (chunks: string[]) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const c of chunks) controller.enqueue(encoder.encode(c));
          controller.close();
        }
      });

    const sseFetch = vi.fn(async () => {
      return new Response(
        makeStream(["id: 1\ndata: hello\n\n", "event: tick\nid: 2\ndata: 42\n\n"]),
        { status: 200, headers: { "content-type": "text/event-stream" } }
      );
    });
    const NodeES = createNodeFetchEventSourceClass(sseFetch);
    const received: Array<{ type: string; data: string; id: string }> = [];
    await new Promise<void>((resolve) => {
      const es = new NodeES("http://localhost/events", { withCredentials: true });
      expect(es.withCredentials).toBe(true);
      let opened = false;
      es.onopen = () => {
        opened = true;
      };
      es.onmessage = (ev) => {
        received.push({ type: ev.type, data: String(ev.data), id: ev.lastEventId });
      };
      const tickHandler = (ev: Event) => {
        const m = ev as MessageEvent;
        received.push({ type: m.type, data: String(m.data), id: m.lastEventId });
      };
      es.addEventListener("tick", tickHandler);
      es.onerror = () => {
        expect(opened).toBe(true);
        es.removeEventListener("tick", tickHandler);
        es.close();
        es.close(); // idempotent
        resolve();
      };
    });
    expect(received).toEqual([
      { type: "message", data: "hello", id: "1" },
      { type: "tick", data: "42", id: "2" }
    ]);

    // Non-OK status and fetch rejection paths + immediate close before fetch resolves
    const errEs = new (createNodeFetchEventSourceClass(
      vi.fn(async () => new Response("nope", { status: 500 }))
    ))("http://localhost/err");
    await new Promise<void>((resolve) => {
      errEs.onerror = () => resolve();
    });

    const rejEs = new (createNodeFetchEventSourceClass(
      vi.fn(async () => {
        throw new Error("offline");
      })
    ))("http://localhost/rej");
    await new Promise<void>((resolve) => {
      rejEs.onerror = () => resolve();
    });

    // Close mid-stream inside message callback covers closed guard inside SSE parser callback
    const midCloseEs = new (createNodeFetchEventSourceClass(
      vi.fn(
        async () => new Response(makeStream(["data: first\n\ndata: second\n\n"]), { status: 200 })
      )
    ))("http://localhost/mid-close");
    await new Promise<void>((resolve) => {
      midCloseEs.onmessage = () => {
        midCloseEs.close();
        resolve();
      };
    });
    await new Promise((r) => setTimeout(r, 15));

    const closedEarlyEs = new (createNodeFetchEventSourceClass(
      vi.fn(async () => new Response(makeStream(["data: late\n\n"]), { status: 200 }))
    ))("http://localhost/early");
    closedEarlyEs.close();
    await new Promise((r) => setTimeout(r, 15));

    // Programmatic replayRealtimeInNode (WS + SSE, autoStart: false, stop(), miss in replay vs strict)
    const wsSession: RealtimeSessionRecord = {
      id: "ws-node-1",
      kind: "websocket",
      signature: "WS::ws://node.local/chat",
      url: "ws://node.local/chat",
      events: [
        { seq: 0, offsetMs: 0, type: "open" },
        {
          seq: 1,
          offsetMs: 10,
          type: "message",
          direction: "incoming",
          dataType: "text",
          data: "hi"
        },
        { seq: 2, offsetMs: 20, type: "close", code: 1000 }
      ]
    };
    const engine = new MockReplayEngine({
      mode: "replay",
      realtime: { timing: "instant" },
      realtimeSessions: [wsSession]
    });

    const seen: string[] = [];
    const replay1 = replayRealtimeInNode(engine, "websocket", "ws://node.local/chat", {
      maxDelayMs: 5,
      onEvent: (ev) => seen.push(ev.type)
    });
    expect(replay1.matched).toBe(true);
    const doneEvents = await replay1.done;
    expect(doneEvents).toHaveLength(3);
    expect(seen).toEqual(["open", "message", "close"]);

    // autoStart: false + stop()
    const replayManual = replayRealtimeInNode(engine, "websocket", "ws://node.local/chat", {
      autoStart: false,
      timing: "realtime"
    });
    replayManual.stop();
    expect(await replayManual.done).toEqual([]);

    // Unmatched in replay mode vs strict mode
    const missReplay = replayRealtimeInNode(engine, "sse", "http://node.local/missing");
    expect(missReplay.matched).toBe(false);
    missReplay.stop();
    expect(await missReplay.done).toEqual([]);

    engine.setMode("strict");
    expect(() => replayRealtimeInNode(engine, "sse", "http://node.local/missing")).toThrow(
      MockReplayStrictError
    );
  });

  it("installServerHarness supports pure Node.js WS/SSE without globals, interceptNodeHttp, readOnly, saveFixtures, and strict methods", async () => {
    const dir = makeTempDir();
    const fixtureFile = path.join(dir, "node-ci.json");

    Reflect.deleteProperty(globalThis, "WebSocket");
    Reflect.deleteProperty(globalThis, "EventSource");

    const harness = installServerHarness({
      mode: "strict",
      fixtureFile,
      readOnly: true,
      interceptFetch: false,
      interceptNodeHttp: true,
      interceptWebSocket: true,
      interceptSSE: true,
      realtime: { timing: "instant" },
      fixtures: [
        {
          signature: "GET::http://node-srv.local/ping::null",
          recordedAt: "2026-12-23T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "http://node-srv.local/ping", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { pong: true } }
        }
      ],
      realtimeSessions: [
        {
          id: "ws-1",
          kind: "websocket",
          signature: "WS::ws://node-srv.local/ws",
          url: "ws://node-srv.local/ws",
          events: [
            { seq: 0, offsetMs: 0, type: "open" },
            {
              seq: 1,
              offsetMs: 0,
              type: "message",
              direction: "incoming",
              dataType: "text",
              data: "welcome"
            }
          ]
        },
        {
          id: "sse-1",
          kind: "sse",
          signature: "SSE::http://node-srv.local/sse",
          url: "http://node-srv.local/sse",
          events: [
            { seq: 0, offsetMs: 0, type: "open" },
            { seq: 1, offsetMs: 0, type: "event", eventType: "message", data: "ping" }
          ]
        }
      ]
    });

    try {
      expect(harness.isStrictMode()).toBe(true);
      expect(typeof globalThis.WebSocket).toBe("function");
      expect(typeof globalThis.EventSource).toBe("function");

      // Replays via node:http
      const pingBody = await new Promise<string>((resolve, reject) => {
        http
          .get("http://node-srv.local/ping", (res) => void readStream(res).then(resolve))
          .on("error", reject);
      });
      expect(JSON.parse(pingBody)).toEqual({ pong: true });

      // Replays WebSocket directly in Node without browser globals
      const wsMsg = await new Promise<string>((resolve) => {
        const ws = new WebSocket("ws://node-srv.local/ws");
        ws.onmessage = (ev) => {
          ws.close();
          resolve(String(ev.data));
        };
      });
      expect(wsMsg).toBe("welcome");

      // Replays SSE directly in Node without browser globals
      const sseMsg = await new Promise<string>((resolve) => {
        const es = new EventSource("http://node-srv.local/sse");
        es.onmessage = (ev) => {
          es.close();
          resolve(String(ev.data));
        };
      });
      expect(sseMsg).toBe("ping");

      // readOnly prevents disk writes
      harness.saveFixtures();
      expect(fs.existsSync(fixtureFile)).toBe(false);

      expect(harness.getStrictViolations()).toEqual([]);
      expect(harness.getUnusedFixtures()).toEqual([]);
      harness.clearStrictViolations();
      expect(() => harness.assertStrict()).not.toThrow();
    } finally {
      harness.uninstall();
    }

    // Restores absent globals cleanly on uninstall!
    expect(globalThis.WebSocket).toBeUndefined();
    expect(globalThis.EventSource).toBeUndefined();

    // Writable saveFixtures() persists fixtures and realtimeSessions
    const writableFile = path.join(dir, "writable.json");
    const writable = installServerHarness({
      mode: "replay",
      fixtureFile: writableFile,
      fixtures: [
        {
          signature: "GET::/saved::null",
          recordedAt: "2026-12-23T00:00:00Z",
          request: { method: "GET", url: "/saved", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { saved: true } }
        }
      ],
      realtimeSessions: [
        {
          id: "ws-saved",
          kind: "websocket",
          signature: "WS::/ws",
          url: "/ws",
          events: []
        }
      ]
    });
    writable.saveFixtures();
    writable.uninstall();
    expect(fs.existsSync(writableFile)).toBe(true);
    const persisted = JSON.parse(fs.readFileSync(writableFile, "utf-8"));
    expect(persisted.fixtures).toHaveLength(1);
    expect(persisted.realtimeSessions).toHaveLength(1);
  });
});
