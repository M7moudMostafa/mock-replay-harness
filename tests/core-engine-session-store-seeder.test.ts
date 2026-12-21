import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FixtureStore,
  MockReplayConfigError,
  MockReplayEngine,
  MockReplayFixtureError,
  ReplaySession,
  SessionManager,
  createSeedFixture,
  generateFixturesFromOpenApi,
  resolveFixtureFilePath,
  type FixtureEntry,
  type OpenApiSpec,
  type RealtimeSessionRecord
} from "../src/core/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "mrh-core-full-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("ReplaySession & SessionManager (session.ts)", () => {
  it("validates session id and supports all session operations, state, stats, and fallbacks", () => {
    expect(() => new ReplaySession("")).toThrow(/non-empty string/);
    expect(() => new ReplaySession("   ")).toThrow(/non-empty string/);

    const noHist = new ReplaySession("no-hist", { recordHistory: false });
    const sampleEntry: FixtureEntry = {
      signature: "GET::/a::null",
      recordedAt: new Date().toISOString(),
      request: { method: "GET", url: "/a", headers: {}, body: null },
      response: { status: 200, headers: {}, body: { ok: true } }
    };
    noHist.recordHit(sampleEntry);
    noHist.recordMiss("sig", { url: "/a" });
    noHist.recordCapture(sampleEntry);
    noHist.recordPassthrough();
    expect(noHist.getHistory()).toEqual([]);
    expect(noHist.getStats()).toEqual({
      hits: 1,
      misses: 1,
      recorded: 1,
      passthrough: 1,
      exhausted: 0
    });

    // Static fallback object & null fallback function -> error branch
    const sess = new ReplaySession("s1");
    sess.setState("k", 42);
    expect(sess.getState()).toEqual({ k: 42 });
    expect(sess.getState("k")).toBe(42);
    expect(sess.deleteState("k")).toBe(true);
    expect(sess.deleteState("k")).toBe(false);

    // Hit with missing request.method fallback
    sess.recordHit({
      ...sampleEntry,
      request: { ...sampleEntry.request, method: "" }
    });
    expect(sess.getHistory()[0].method).toBe("GET");

    const staticFallbackRes = sess.resolveMatch(
      "GET::/a::null",
      [sampleEntry],
      { url: "/a" },
      {
        enabled: true,
        onExhausted: "fallback",
        fallbackResponse: { body: { fb: true }, contentType: "application/json" }
      }
    );
    expect(staticFallbackRes.fallback).toBe(false);
    const exhaustedStatic = sess.resolveMatch(
      "GET::/a::null",
      [sampleEntry],
      { url: "/a" },
      {
        enabled: true,
        onExhausted: "fallback",
        fallbackResponse: { contentType: "text/plain" }
      }
    );
    expect(exhaustedStatic.fallback).toBe(true);
    expect(exhaustedStatic.entry!.response.status).toBe(200);
    expect(exhaustedStatic.entry!.response.contentType).toBe("text/plain");

    // Fallback function returning null -> returns null entry (exhausted)
    const exhaustedNull = sess.resolveMatch(
      "GET::/a::null",
      [sampleEntry],
      { url: "/a" },
      { enabled: true, onExhausted: "fallback", fallbackResponse: () => null }
    );
    expect(exhaustedNull.entry).toBeNull();
    expect(exhaustedNull.exhausted).toBe(true);

    // SessionManager operations
    const mgr = new SessionManager();
    const auto1 = mgr.createSession();
    expect(auto1.id).toBe("session-1");
    expect(mgr.createSession("session-1")).toBe(auto1);
    expect(mgr.getActiveSession().id).toBe("default");
    expect(mgr.setActiveSession("custom").id).toBe("custom");
    expect(mgr.listSessions()).toEqual(["default", "session-1", "custom"]);
    expect(mgr.resetSession("missing")).toBe(false);
    expect(mgr.resetSequence("sig", "missing")).toBe(false);
    expect(mgr.deleteSession("default")).toBe(false);
    expect(mgr.deleteSession("custom")).toBe(true);
    expect(mgr.getActiveSessionId()).toBe("default");
    mgr.resetAll();
  });
});

describe("FixtureStore Comprehensive Operations (store.ts)", () => {
  it("resolves fixture paths, validates inputs, handles corrupted files, append, remove, and persistence errors", () => {
    expect(resolveFixtureFilePath({}, "/tmp/root")).toBe(
      "/tmp/root/fixtures/mock-replay-session.json"
    );
    expect(resolveFixtureFilePath({ fixturesDir: "fx" }, "/tmp/root")).toBe(
      "/tmp/root/fx/mock-replay-session.json"
    );
    expect(resolveFixtureFilePath({ fixtureFile: "a.json" }, "/tmp/root")).toBe("/tmp/root/a.json");

    expect(() => new FixtureStore("")).toThrow(MockReplayFixtureError);

    const dir = makeTempDir();
    const primary = path.join(dir, "primary.json");

    // Empty file on disk loads cleanly
    fs.writeFileSync(primary, "   \n", "utf-8");
    const emptyStore = new FixtureStore(primary);
    expect(emptyStore.count()).toBe(0);

    // Invalid schema format (valid JSON, neither array nor { fixtures })
    fs.writeFileSync(primary, JSON.stringify({ wrong: true }), "utf-8");
    expect(() => new FixtureStore(primary)).toThrow(MockReplayFixtureError);

    // onCorrupted: "warn" recovers gracefully
    const warnings: string[] = [];
    const warnStore = new FixtureStore(primary, {
      onCorrupted: "warn",
      onWarning: (m) => warnings.push(m)
    });
    expect(warnStore.count()).toBe(0);
    expect(warnings).toHaveLength(1);

    // Sidecar files in fixturesDir (including non-json, subdirectories, realtime sessions, unreadable dir)
    const sidecarA = path.join(dir, "a-extra.json");
    const sidecarB = path.join(dir, "b-extra.json");
    fs.mkdirSync(path.join(dir, "nested-dir"));
    fs.writeFileSync(path.join(dir, "notes.txt"), "ignore", "utf-8");
    fs.writeFileSync(
      sidecarA,
      JSON.stringify({
        schemaVersion: 1,
        fixtures: [
          {
            signature: "GET::/sidecar::null",
            recordedAt: "2026-01-01T00:00:00Z",
            request: { method: "GET", url: "/sidecar", headers: {}, body: null },
            response: { status: 200, headers: {}, body: { from: "a" } }
          }
        ],
        realtimeSessions: [
          {
            id: "rt-sidecar",
            kind: "sse",
            signature: "SSE::/events",
            url: "/events",
            events: []
          }
        ]
      }),
      "utf-8"
    );
    fs.writeFileSync(sidecarB, "[]", "utf-8");

    fs.writeFileSync(primary, "[]", "utf-8");
    const dirStore = new FixtureStore(primary, { fixturesDir: dir });
    expect(dirStore.entries).toHaveLength(1);
    expect(dirStore.realtimeSessions).toHaveLength(1);
    expect(dirStore.find("GET::/missing::null")).toBeNull();
    expect(dirStore.toSchema().realtimeSessions).toHaveLength(1);

    // Append mode, session/scenario isolation, findAll sorting, remove with filters
    const baseEntry: FixtureEntry = {
      signature: "GET::/seq::null",
      recordedAt: "2026-01-01T00:00:00Z",
      request: { method: "GET", url: "/seq", headers: {}, body: null },
      response: { status: 200, headers: {}, body: { n: 1 } }
    };
    dirStore.save(baseEntry, { append: true });
    dirStore.save(
      { ...baseEntry, response: { ...baseEntry.response, body: { n: 2 } } },
      { append: true }
    );
    dirStore.save({ ...baseEntry, sequenceIndex: 5, order: 2 }, { append: true });
    dirStore.save({ ...baseEntry, sessionId: "s1", scenario: "err", sequenceIndex: 0 });
    dirStore.save({ ...baseEntry, sessionId: "s1", scenario: "err", sequenceIndex: 0, order: 1 });
    // Entry without sequenceIndex vs entry with sequenceIndex
    dirStore.save({ ...baseEntry, sessionId: "s2" });
    dirStore.save({ ...baseEntry, sessionId: "s2", sequenceIndex: 0 });
    dirStore.save({ ...baseEntry, sessionId: "s2", order: 1 });

    expect(dirStore.findAll("GET::/seq::null", { sessionId: null, scenario: null })).toHaveLength(
      3
    );
    expect(dirStore.findAll("GET::/seq::null", { sessionId: "s1", scenario: "err" })).toHaveLength(
      1
    );
    expect(dirStore.findAll("GET::/seq::null", { sessionId: "s2" })).toHaveLength(2);

    expect(dirStore.remove("GET::/seq::null", { sequenceIndex: 999 })).toBe(false);
    expect(dirStore.remove("GET::/seq::null", { sessionId: "s1", scenario: "err" })).toBe(true);
    expect(dirStore.remove("GET::/seq::null", { sequenceIndex: 0, sessionId: null })).toBe(true);

    // Realtime save / upsert by id and by signature/session/scenario/seq + removeRealtimeSession
    expect(() => dirStore.saveRealtimeSession({} as unknown as RealtimeSessionRecord)).toThrow(
      MockReplayFixtureError
    );

    const rt1: RealtimeSessionRecord = {
      id: "rt-1",
      kind: "websocket",
      signature: "WS::/a",
      url: "/a",
      events: []
    };
    dirStore.saveRealtimeSession(rt1);
    // Update by matching id
    dirStore.saveRealtimeSession({ ...rt1, durationMs: 50 });
    // Different signature
    dirStore.saveRealtimeSession({ ...rt1, id: "rt-2", signature: "WS::/b" });
    // Different sessionId
    dirStore.saveRealtimeSession({ ...rt1, id: "rt-3", sessionId: "s1" });
    // Different scenario
    dirStore.saveRealtimeSession({ ...rt1, id: "rt-4", scenario: "err" });
    // Matching signature/session/scenario/seq without id match (upsert)
    dirStore.saveRealtimeSession({ ...rt1, id: "rt-new-id", sequenceIndex: 0 });

    expect(dirStore.removeRealtimeSession("WS::/missing")).toBe(false);
    expect(dirStore.removeRealtimeSession("WS::/a", { id: "nonexistent" })).toBe(false);
    expect(dirStore.removeRealtimeSession("WS::/a", { sessionId: "s1" })).toBe(true);
    expect(dirStore.removeRealtimeSession("WS::/a", { id: "rt-new-id" })).toBe(true);

    // Handle readdirSync error gracefully
    vi.spyOn(fs, "readdirSync").mockImplementationOnce(() => {
      throw new Error("EACCES");
    });
    expect(dirStore.loadFromDisk()).toBeInstanceOf(Array);

    // Handle persist error + cleanup of temp file
    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw new Error("ENOSPC");
    });
    expect(() => dirStore.persist()).toThrow("ENOSPC");
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toHaveLength(0);

    // Handle unlinkSync error during cleanup
    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw new Error("ENOSPC2");
    });
    vi.spyOn(fs, "unlinkSync").mockImplementationOnce(() => {
      throw new Error("EPERM");
    });
    expect(() => dirStore.persist()).toThrow("ENOSPC2");
  });
});

describe("OpenAPI & Seeder Comprehensive Tests (seeder.ts)", () => {
  it("covers all OpenAPI 3.x & Swagger 2.0 schema types, formats, $ref chains/cycles, requestBody, and response variants", () => {
    expect(() => generateFixturesFromOpenApi({} as unknown as OpenApiSpec)).toThrow(
      /Invalid OpenAPI specification/
    );

    const spec: OpenApiSpec = {
      openapi: "3.0.3",
      basePath: "/v1/",
      paths: {
        "/invalid-item": null as unknown as Record<string, unknown>,
        "/items/{id}/{slug}": {
          parameters: [
            { $ref: "#/components/parameters/IdParam" },
            { name: "slug", in: "path" },
            { name: "q", in: "query" }
          ],
          "x-custom": true,
          post: {
            requestBody: { $ref: "#/components/requestBodies/CreateItem" },
            responses: {
              default: { description: "non-numeric skipped" },
              "200": { $ref: "#/components/responses/ItemResponse" },
              "201": {
                description: "Created",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/AllTypes" }
                  }
                }
              },
              "204": { description: "No Content" },
              "400": { description: "Bad Request" },
              "404": { $ref: "#/components/responses/MissingRef" }
            }
          }
        },
        "/all-types/{id}": {
          post: {
            parameters: [
              { $ref: "#/components/parameters/IdParam" },
              { $ref: "#/components/parameters/BrokenRef" },
              { name: "missing", in: "path" }
            ],
            requestBody: { $ref: "#/components/requestBodies/CreateItem" },
            responses: {
              "200": { $ref: "#/components/responses/ItemResponse" },
              "201": {
                description: "Created",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/AllTypes" }
                  }
                }
              },
              "204": { description: "No content" },
              "400": {
                description: "Bad Request Example",
                content: {
                  "application/json": {
                    example: { error: "bad" }
                  }
                }
              },
              "404": {
                description: "Not Found Schema",
                content: {
                  "application/json": {
                    schema: { type: "object", properties: { msg: { type: "string" } } }
                  }
                }
              },
              "422": { $ref: "#/components/responses/BrokenResponse" }
            }
          },
          get: {
            parameters: [{ $ref: "#/components/parameters/BrokenRef" }, { name: "id", in: "path" }],
            responses: {
              "200": { description: "Plain text OK without schema" },
              "400": {
                description: "Error with default example key and $ref example",
                content: {
                  "application/json": {
                    examples: {
                      default: { $ref: "#/components/examples/ReqEx" }
                    }
                  }
                }
              }
            }
          },
          put: {
            requestBody: { $ref: "#/components/requestBodies/MissingRb" },
            responses: {
              "200": { description: "ok" }
            }
          },
          patch: {
            requestBody: {
              content: {
                "application/json": {
                  examples: {
                    inline: { value: { inline: true } }
                  }
                }
              }
            },
            responses: { "200": { description: "ok" } }
          },
          delete: {
            requestBody: {
              content: {
                "application/json": {
                  examples: {}
                }
              }
            },
            responses: { "200": { description: "ok" } }
          }
        },
        "/swagger2/{id}": {
          post: {
            parameters: [
              { $ref: "#/components/parameters/SwaggerBodyParam" },
              { name: "id", in: "path", schema: { type: "string" } },
              {
                name: "body",
                in: "body",
                schema: { type: "object", properties: { title: { type: "string" } } }
              }
            ],
            responses: {
              "200": {
                description: "Swagger example",
                examples: { "application/json": { ok: true } }
              },
              "202": {
                description: "Swagger schema",
                schema: { type: "array" }
              },
              "401": {
                description: "Swagger error example",
                examples: { "application/json": { denied: true } }
              },
              "403": {
                description: "Swagger error schema",
                schema: { type: "string" }
              },
              "500": {
                description: ""
              }
            }
          },
          delete: {}
        },
        "/examples-req": {
          put: {
            requestBody: {
              content: {
                "application/json": {
                  examples: {
                    first: { $ref: "#/components/examples/ReqEx" }
                  }
                }
              }
            },
            responses: {
              "200": {
                content: {
                  "application/json": {
                    examples: {
                      bad: { description: "no value" }
                    },
                    schema: { $ref: "#/components/schemas/CyclicA" }
                  }
                }
              }
            }
          },
          patch: {
            requestBody: {
              content: {
                "application/json": {
                  example: { direct: true }
                }
              }
            },
            responses: {
              "200": {
                description: "ok",
                content: {
                  "application/json": {
                    schema: { $ref: "external.json#/NotLocal" }
                  }
                }
              }
            }
          }
        }
      },
      components: {
        parameters: {
          IdParam: { name: "id", in: "path", schema: { type: "number" } },
          SwaggerBodyParam: {
            name: "body",
            in: "body",
            schema: { type: "object", properties: { fromRef: { type: "boolean" } } }
          }
        },
        examples: {
          ReqEx: { value: { name: "from-example" } }
        },
        requestBodies: {
          CreateItem: {
            content: {
              "application/json": {
                schema: { type: "object", properties: { name: { type: "string" } } }
              }
            }
          }
        },
        responses: {
          ItemResponse: { $ref: "#/components/responses/ItemResponseTarget" },
          ItemResponseTarget: {
            description: "Target",
            content: {
              "application/json": {
                example: { ok: 1 }
              }
            }
          },
          BrokenResponse: "not-an-object"
        },
        schemas: {
          CyclicA: { $ref: "#/components/schemas/CyclicB" },
          CyclicB: {
            type: "object",
            properties: {
              self: { $ref: "#/components/schemas/CyclicA" },
              badSelfRef: { $ref: "#/components/schemas/LoopRef" }
            }
          },
          LoopRef: { $ref: "#/components/schemas/LoopRef" },
          AllTypes: {
            allOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  defVal: { default: "abc" },
                  numVal: { type: "number" },
                  intVal: { type: "integer" },
                  one: { oneOf: [{ type: "boolean" }] },
                  any: { anyOf: [{ type: "null" }] },
                  arr: { type: "array", items: { type: ["string", "null"], format: "uuid" } },
                  dt: { type: "string", format: "date-time" },
                  d: { type: "string", format: "date" },
                  u: { type: "string", format: "uri" },
                  url: { type: "string", format: "url" },
                  plain: {},
                  unknownType: { type: "custom-type" },
                  nonObjProp: null as unknown as Record<string, unknown>,
                  emptyObj: { type: "object" }
                }
              }
            ]
          }
        }
      }
    };

    const fixtures = generateFixturesFromOpenApi(spec, { includeErrors: true });
    expect(fixtures.length).toBeGreaterThan(5);

    // includeErrors: false & explicit scenario override
    const noErrFixtures = generateFixturesFromOpenApi(spec, {
      includeErrors: false,
      scenario: "custom"
    });
    expect(createSeedFixture({ url: "" }).request.url).toBe("/");
    expect(noErrFixtures.every((f) => f.response.status < 400 && f.scenario === "custom")).toBe(
      true
    );

    // Seed 204 No Content and non-REST (JSON-RPC) fixture
    const noContent = createSeedFixture({ method: "DELETE", url: "" }, { status: 204 });
    expect(noContent.response.statusText).toBe("No Content");
    expect(noContent.response.body).toBeNull();
    expect(noContent.request.url).toBe("/");

    const rpcSeed = createSeedFixture(
      { method: "POST", url: "/rpc", body: { jsonrpc: "2.0", method: "ping", id: 1 } },
      {
        responseBody: { jsonrpc: "2.0", result: "pong", id: 1 },
        matching: { exact: false },
        protocols: { jsonRpc: true },
        sanitization: { enabled: true }
      }
    );
    expect(rpcSeed.protocol).toBe("json-rpc");
    expect(rpcSeed.protocolMeta?.rpcMethod).toBe("ping");
  });
});

describe("MockReplayEngine Complete API & Edge Cases (engine.ts)", () => {
  it("exercises all engine controls, session handles, matchFn, exportFixtures, hasFixture, and filters", async () => {
    const onReplay = vi.fn();
    const engine = new MockReplayEngine({
      mode: "record",
      sanitization: { enabled: false },
      stateful: { enabled: false },
      onReplay
    });

    expect(() => engine.setMode("invalid" as "replay")).toThrow(MockReplayConfigError);
    expect(() => engine.setScenario("  ")).toThrow(MockReplayConfigError);
    expect(engine.getScenario()).toBe("default");
    expect(engine.isPassthroughMode()).toBe(false);
    expect(engine.shouldIntercept("/api/a")).toBe(true);
    engine.setMode("passthrough");
    expect(engine.shouldIntercept("/api/a")).toBe(false);
    engine.setMode("record");

    expect(engine.detectProtocol({ method: "GET", url: "/api/a" }).protocol).toBe("rest");
    expect(engine.normalizeRequest({ method: "GET", url: "/api/a?b=2&a=1" }).url).toBe(
      "/api/a?a=1&b=2"
    );

    // Session handle complete API
    const s = engine.createSession("work");
    expect(engine.getSession("work")).toBe(s);
    expect(engine.getSession("missing")).toBeNull();
    expect(engine.getActiveSession().id).toBe("default");
    expect(engine.getActiveSessionId()).toBe("default");
    expect(engine.setActiveSession("work").id).toBe("work");
    expect(engine.listSessions()).toContain("work");

    await s.record({ url: "/api/work" }, { status: 200, body: { w: 1 } });
    expect(engine.hasFixture({ method: "GET", url: "/api/work" })).toBe(true);
    expect(engine.hasFixture({ method: "GET", url: "/api/missing" })).toBe(false);

    engine.setMode("replay");
    const hit = s.findMatch({ method: "GET", url: "/api/work" });
    expect(hit.entry).not.toBeNull();
    engine.notifyHit(hit.entry!);
    expect(onReplay).toHaveBeenCalledTimes(1);
    expect(s.getOccurrenceCount(hit.signature)).toBe(1);
    expect(s.getHistory()).toHaveLength(2);
    expect(s.getStats().hits).toBe(1);
    s.setState("k", "v");
    expect(s.getState()).toEqual({ k: "v" });
    expect(s.getState("k")).toBe("v");
    expect(s.deleteState("k")).toBe(true);
    s.resetSequence();
    expect(s.getOccurrenceCount(hit.signature)).toBe(0);

    // Filtering getFixtures & getFixtureSequence & exportFixtures
    expect(
      engine.getFixtures({ sessionId: "work", protocol: "rest", scenario: null })
    ).toHaveLength(1);
    expect(engine.getFixtures({ sessionId: "other" })).toHaveLength(0);
    expect(engine.getFixtures({ protocol: "graphql" })).toHaveLength(0);
    expect(engine.getFixtures({ scenario: "empty" })).toHaveLength(0);
    expect(engine.getFixtureSequence(hit.signature)).toHaveLength(1);

    // Realtime delegation through engine
    engine.loadRealtimeSessions([
      { id: "ws-1", kind: "websocket", signature: "WS::/live", url: "/live", events: [] }
    ]);
    expect(engine.getRealtimeSessions()).toHaveLength(1);
    expect(engine.exportFixtures().realtimeSessions).toHaveLength(1);
    engine.setReplaySpeed(5);
    expect(engine.getRealtimeStats().activeConnections).toBe(0);
    engine.resetRealtime();
    engine.stopAllRealtime();
    engine.clearRealtimeSessions();
    expect(engine.exportFixtures().realtimeSessions).toBeUndefined();

    // Session cleanup & reset methods
    expect(engine.getSessionHistory("missing")).toEqual([]);
    engine.resetAllSessions();
    expect(engine.deleteSession("work")).toBe(true);
    engine.resetStats();
    expect(engine.getStats().hits).toBe(0);
    engine.clearFixtures();
    expect(engine.getFixtures()).toHaveLength(0);

    // Engine with custom matchFn & loadFixtures object with realtimeSessions & invalid entries
    const customEngine = new MockReplayEngine({
      mode: "record",
      matchFn: (req) => `CUSTOM::${req.url}`,
      fixtures: {
        fixtures: [
          {
            signature: "CUSTOM::/pre",
            recordedAt: "2026-01-01T00:00:00Z",
            request: { method: "GET", url: "/pre", headers: {}, body: null },
            response: { status: 200, headers: {}, body: { ok: 1 } }
          },
          {
            signature: "CUSTOM::/pre",
            recordedAt: "2026-01-01T00:00:01Z",
            order: 1,
            request: { method: "GET", url: "/pre", headers: {}, body: null },
            response: { status: 200, headers: {}, body: { ok: 2 } }
          },
          null as unknown as FixtureEntry
        ],
        realtimeSessions: [
          { id: "rt-init", kind: "sse", signature: "SSE::/s", url: "/s", events: [] }
        ]
      }
    });
    expect(customEngine.getRealtimeSessions()).toHaveLength(1);
    customEngine.loadFixtures([
      {
        signature: "CUSTOM::",
        recordedAt: "2026-01-01T00:00:00Z",
        seeded: true,
        sequenceIndex: 0,
        request: { method: "GET", url: "", headers: {}, body: null },
        response: { status: 200, headers: {}, body: { a: 1 } }
      }
    ]);
    // Replace seeded entry at sequenceIndex 0 with real recorded entry
    await customEngine.record({ url: "" }, { status: 200, body: { a: 2 } });
    // Also test recording with seeded: true option
    await customEngine.record({ url: "/seeded-opt" }, { status: 200, body: { s: 1 } }, undefined, {
      seeded: true
    });
    // Overwrite same sequenceIndex entry
    customEngine.loadFixtures([
      {
        signature: "CUSTOM::/pre",
        recordedAt: "2026-01-01T00:00:02Z",
        sequenceIndex: 0,
        request: { method: "GET", url: "/pre", headers: {}, body: null },
        response: { status: 200, headers: {}, body: { ok: 3 } }
      },
      {
        signature: "CUSTOM::/pre",
        recordedAt: "2026-01-01T00:00:03Z",
        sequenceIndex: 0,
        request: { method: "GET", url: "/pre", headers: {}, body: null },
        response: { status: 200, headers: {}, body: { ok: 4 } }
      }
    ]);
    customEngine.setMode("replay");
    expect(customEngine.findMatch({ url: "" }).entry!.response.body).toEqual({ a: 2 });
    customEngine.notifyMiss("CUSTOM::/miss", { url: "/miss" });
    customEngine.notifyPassthrough({ label: "GET /pass" });
    customEngine.loadFixtures({} as unknown as FixtureEntry[]);

    // Sequencing error exhaustion diagnostics
    const exhaustedEngine = new MockReplayEngine({
      mode: "replay",
      sequencing: { enabled: true, onExhausted: "error" },
      fixtures: [
        {
          signature: "GET::/once::null",
          recordedAt: "2026-01-01T00:00:00Z",
          sequenceIndex: 0,
          request: { method: "GET", url: "/once", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { ok: 1 } }
        }
      ]
    });
    expect(exhaustedEngine.findMatch({ method: "GET", url: "/once" }).entry).not.toBeNull();
    const exMiss = exhaustedEngine.findMatch({ method: "GET", url: "/once" });
    expect(exMiss.entry).toBeNull();
    expect(exMiss.exhausted).toBe(true);
    expect(exMiss.diagnostics!.hint).toContain("exhausted");

    // Custom matcher returning null from second resolveBatchFallback call
    let calls = 0;
    const batchEngine = new MockReplayEngine({
      mode: "replay",
      protocols: {
        custom: [
          {
            name: "flaky-batch",
            detect: () => true,
            buildSignature: () => "FB::1",
            resolveBatchFallback: () => {
              calls += 1;
              return calls === 1 ? { status: 200, headers: {}, body: [] } : null;
            }
          }
        ]
      }
    });
    expect(batchEngine.findMatch({ url: "/fb" }).entry).toBeNull();

    // Synthesized batch fallback with omitted method & body, plus sortCandidates tie-breakers,
    // session isolation empty shared list, seeded overwrite without sequenceIndex, and protocol filtering
    const synthBatchEngine = new MockReplayEngine({
      mode: "replay",
      protocols: {
        custom: [
          {
            name: "custom-batch",
            detect: () => true,
            buildSignature: () => "CB::1",
            resolveBatchFallback: () => ({ status: 200, headers: {}, body: [1, 2] })
          }
        ]
      }
    });
    const synthMatch = synthBatchEngine.findMatch({ url: "/cb" });
    expect(synthMatch.entry?.request.method).toBe("POST");
    expect(synthMatch.entry?.request.body).toBeNull();

    const isoEngine = new MockReplayEngine({
      mode: "replay",
      stateful: { enabled: true, isolateSessions: true },
      sequencing: { enabled: true },
      fixtures: [
        {
          signature: "GET::/iso::null",
          recordedAt: "2026-01-01T00:00:00Z",
          sessionId: "sess-only",
          request: { method: "GET", url: "/iso", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { ok: 1 } }
        },
        {
          signature: "GET::/tie::null",
          recordedAt: "2026-01-01T00:00:00Z",
          order: 2,
          request: { method: "GET", url: "/tie", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { order: 2 } }
        },
        {
          signature: "GET::/tie::null",
          recordedAt: "2026-01-01T00:00:01Z",
          request: { method: "GET", url: "/tie", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { order: 0 } }
        },
        {
          signature: "GET::/tie::null",
          recordedAt: "2026-01-01T00:00:01Z",
          order: 5,
          request: { method: "GET", url: "/tie", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { order: 5 } }
        },
        {
          signature: "GET::/tie::null",
          recordedAt: "2026-01-01T00:00:02Z",
          request: { method: "GET", url: "/tie", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { order: -1 } }
        },
        {
          signature: "GET::/tie::null",
          recordedAt: "2026-01-01T00:00:02Z",
          sequenceIndex: 0,
          order: 1,
          request: { method: "GET", url: "/tie", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { seq: 0 } }
        },
        {
          signature: "GET::/seed-no-seq::null",
          recordedAt: "2026-01-01T00:00:00Z",
          seeded: true,
          request: { method: "GET", url: "/seed-no-seq", headers: {}, body: null },
          response: { status: 200, headers: {}, body: { v: 1 } }
        },
        {
          signature: "GRAPHQL::POST::/graphql::Q::{}",
          protocol: "graphql",
          scenario: "err",
          recordedAt: "2026-01-01T00:00:00Z",
          request: {
            method: "POST",
            url: "/graphql",
            headers: {},
            body: { query: "query Q { a }" }
          },
          response: { status: 200, headers: {}, body: { data: { a: 1 } } }
        }
      ]
    });
    // Querying from a different session sees no shared entries -> _filterByScenario([], ...)
    expect(
      isoEngine.findMatch({ method: "GET", url: "/iso" }, { sessionId: "other" }).entry
    ).toBeNull();
    // Querying with explicit empty scenario "" falls back to "default"
    expect(
      isoEngine.findMatch({ method: "GET", url: "/tie" }, { scenario: "" }).entry
    ).not.toBeNull();
    // Sorting candidates with mixed missing/present sequenceIndex & order
    const tieSeq = isoEngine.getFixtureSequence("GET::/tie::null");
    expect(tieSeq).toHaveLength(5);
    expect(tieSeq[0].response.body).toEqual({ seq: 0 });
    expect(tieSeq[4].response.body).toEqual({ order: 5 });
    // Overwriting a seeded fixture that had no sequenceIndex with a non-seeded entry without sequenceIndex
    isoEngine.loadFixtures([
      {
        signature: "GET::/seed-no-seq::null",
        recordedAt: "2026-01-01T00:00:05Z",
        request: { method: "GET", url: "/seed-no-seq", headers: {}, body: null },
        response: { status: 200, headers: {}, body: { v: 2 } }
      }
    ]);
    expect(isoEngine.getFixtureSequence("GET::/seed-no-seq::null")[0].response.body).toEqual({
      v: 2
    });
    // Protocol, sessionId & scenario filtering on entries
    expect(isoEngine.getFixtures({ protocol: "rest" }).length).toBeGreaterThanOrEqual(4);
    expect(isoEngine.getFixtures({ protocol: "graphql" })).toHaveLength(1);
    expect(isoEngine.getFixtures({ sessionId: "sess-only" })).toHaveLength(1);
    expect(isoEngine.getFixtures({ sessionId: null }).length).toBeGreaterThanOrEqual(5);
    expect(isoEngine.getFixtures({ scenario: "err" })).toHaveLength(1);
    expect(isoEngine.getFixtures({ scenario: "nonexistent" })).toHaveLength(0);
    expect(isoEngine.getFixtures({ scenario: null }).length).toBeGreaterThanOrEqual(5);

    // Additional FixtureStore edge cases: scenario realtime identity, warn without onWarning, findAll scenario/sort, seeded overwrite, remove with scenario
    const storeDir = makeTempDir();
    const corruptMain = path.join(storeDir, "corrupt-main.json");
    fs.writeFileSync(corruptMain, "{bad", "utf-8");
    const extraDir = path.join(storeDir, "extra");
    fs.mkdirSync(extraDir, { recursive: true });
    fs.writeFileSync(path.join(extraDir, "corrupt-extra.json"), "{bad", "utf-8");
    // No onWarning callback passed -> covers optional chaining false branches
    const silentWarnStore = new FixtureStore(corruptMain, {
      fixturesDir: extraDir,
      onCorrupted: "warn"
    });
    expect(silentWarnStore.count()).toBe(0);

    const store2 = new FixtureStore(path.join(storeDir, "scenarios.json"));
    store2.saveRealtimeSession({
      id: "chat-a",
      kind: "websocket",
      signature: "WS::/chat",
      url: "/chat",
      scenario: "a",
      events: []
    });
    store2.saveRealtimeSession({
      id: "chat-b",
      kind: "websocket",
      signature: "WS::/chat",
      url: "/chat",
      scenario: "b",
      events: []
    });
    store2.saveRealtimeSession({
      id: "chat-default",
      kind: "websocket",
      signature: "WS::/chat",
      url: "/chat",
      events: []
    });
    store2.saveRealtimeSession({
      id: "chat-default-seq1",
      kind: "websocket",
      signature: "WS::/chat",
      url: "/chat",
      sequenceIndex: 1,
      events: []
    });
    store2.saveRealtimeSession({
      id: "chat-default-seq2",
      kind: "websocket",
      signature: "WS::/chat",
      url: "/chat",
      sequenceIndex: 2,
      events: []
    });
    // Upserts chat-default (both lack sequenceIndex -> default 0)
    store2.saveRealtimeSession({
      id: "chat-default-noseq",
      kind: "websocket",
      signature: "WS::/chat",
      url: "/chat",
      events: []
    });
    expect(store2.countRealtime()).toBe(5);

    store2.save({
      signature: "GET::/s::null",
      recordedAt: "2026-01-01T00:00:00Z",
      scenario: "a",
      seeded: true,
      request: { method: "GET", url: "/s", headers: {}, body: null },
      response: { status: 200, headers: {}, body: { v: 1 } }
    });
    // Replace seeded fixture with real fixture (both lacking sequenceIndex)
    store2.save({
      signature: "GET::/s::null",
      recordedAt: "2026-01-01T00:00:01Z",
      scenario: "a",
      request: { method: "GET", url: "/s", headers: {}, body: null },
      response: { status: 200, headers: {}, body: { v: 2 } }
    });
    store2.save({
      signature: "GET::/s::null",
      recordedAt: "2026-01-01T00:00:02Z",
      scenario: "b",
      sessionId: "s1",
      sequenceIndex: 0,
      order: 2,
      request: { method: "GET", url: "/s", headers: {}, body: null },
      response: { status: 200, headers: {}, body: { v: 3 } }
    });
    store2.save(
      {
        signature: "GET::/s::null",
        recordedAt: "2026-01-01T00:00:03Z",
        scenario: "b",
        sessionId: "s1",
        sequenceIndex: 0,
        order: 1,
        request: { method: "GET", url: "/s", headers: {}, body: null },
        response: { status: 200, headers: {}, body: { v: 41 } }
      },
      { append: true }
    );
    store2.save(
      {
        signature: "GET::/s::null",
        recordedAt: "2026-01-01T00:00:03Z",
        scenario: "b",
        sessionId: "s1",
        sequenceIndex: 0,
        request: { method: "GET", url: "/s", headers: {}, body: null },
        response: { status: 200, headers: {}, body: { v: 4 } }
      },
      { append: true }
    );
    store2.save(
      {
        signature: "GET::/s::null",
        recordedAt: "2026-01-01T00:00:04Z",
        scenario: "b",
        sessionId: "s1",
        sequenceIndex: 1,
        order: 5,
        request: { method: "GET", url: "/s", headers: {}, body: null },
        response: { status: 200, headers: {}, body: { v: 5 } }
      },
      { append: true }
    );
    store2.save({
      signature: "GET::/s::null",
      recordedAt: "2026-01-01T00:00:05Z",
      scenario: "b",
      sessionId: "s1",
      request: { method: "GET", url: "/s", headers: {}, body: null },
      response: { status: 200, headers: {}, body: { v: 6 } }
    });
    expect(store2.findAll("GET::/s::null", { scenario: "a" })).toHaveLength(1);
    const scenB = store2.findAll("GET::/s::null", { scenario: "b" });
    expect(scenB).toHaveLength(5);
    expect(scenB[4].response.body).toEqual({ v: 5 });

    // remove with sequenceIndex, sessionId & scenario filters (keeping non-matching entries)
    expect(store2.remove("GET::/s::null", { sequenceIndex: 1 })).toBe(true);
    expect(store2.remove("GET::/s::null", { sessionId: "other" })).toBe(false);
    expect(store2.remove("GET::/s::null", { scenario: "a" })).toBe(true);
    expect(store2.remove("GET::/s::null", { sessionId: "s1", scenario: "b" })).toBe(true);
    // remove with sessionId/scenario when entries have undefined sessionId/scenario + another signature kept
    store2.save({
      signature: "GET::/keep::null",
      recordedAt: "2026-01-01T00:00:05Z",
      request: { method: "GET", url: "/keep", headers: {}, body: null },
      response: { status: 200, headers: {}, body: null }
    });
    store2.save({
      signature: "GET::/undef::null",
      recordedAt: "2026-01-01T00:00:06Z",
      request: { method: "GET", url: "/undef", headers: {}, body: null },
      response: { status: 200, headers: {}, body: null }
    });
    expect(store2.remove("GET::/undef::null", { sessionId: "mismatch" })).toBe(false);
    expect(store2.remove("GET::/undef::null", { scenario: "mismatch" })).toBe(false);
    expect(store2.remove("GET::/undef::null", { sessionId: null, scenario: null })).toBe(true);
    expect(store2.find("GET::/keep::null")).not.toBeNull();
  });
});
