import http from "node:http";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installHarness } from "../src/browser/index.js";
import { installSSEHarness } from "../src/browser/sse.js";
import { installWebSocketHarness } from "../src/browser/websocket.js";
import { installXHRHarness } from "../src/browser/xhr.js";
import {
  ChaosEngine,
  NETWORK_PROFILES,
  NETWORK_PROFILE_NAMES,
  SeededRandom,
  applyMalformedRealtimeEvent,
  applyMalformedResponse,
  computeSimulatedDelayMs,
  estimatePayloadBytes,
  hashSeed,
  normalizeChaosConfig,
  resolveNetworkProfile
} from "../src/core/chaos/index.js";
import { MockReplayEngine } from "../src/core/engine.js";
import { buildRealtimeSignature } from "../src/core/realtime/manager.js";
import {
  MockReplayChaosError,
  MockReplayConfigError,
  type ChaosEvent,
  type FixtureEntry,
  type RealtimeEvent,
  type RecordedResponse
} from "../src/core/types.js";
import {
  attachPlaywrightHarness,
  type PlaywrightRouteLike,
  type PlaywrightTargetLike,
  type PlaywrightWebSocketRouteLike
} from "../src/playwright/index.js";
import { installServerHarness } from "../src/server/index.js";
import { installNodeHttpHarness } from "../src/server/node-http.js";
import { createVitestHarness } from "../src/vitest/index.js";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function makeFixture(
  url: string,
  body: unknown = { id: 1, name: "Ada", active: true }
): FixtureEntry {
  return {
    signature: `GET::${url}::null`,
    recordedAt: "2026-01-01T00:00:00.000Z",
    request: { method: "GET", url, headers: {}, body: null },
    response: {
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body,
      contentType: "application/json"
    }
  };
}

describe("Chaos Engine — Seeded PRNG, Network Profiles & Malformed Responses", () => {
  it("produces deterministic random sequences from numeric and string seeds", () => {
    expect(hashSeed("seed-a")).toBe(hashSeed("seed-a"));
    expect(hashSeed("seed-a")).not.toBe(hashSeed("seed-b"));
    expect(hashSeed(0)).toBe(0);
    expect(hashSeed(-42)).toBeGreaterThan(0);

    const r1 = new SeededRandom("qa-42");
    const r2 = new SeededRandom("qa-42");
    expect(r1.getSeed()).toBe("qa-42");
    const seq1 = [r1.next(), r1.nextRange(1, 100), r1.chance(0.5), r1.pick(["a", "b", "c"])];
    const seq2 = [r2.next(), r2.nextRange(1, 100), r2.chance(0.5), r2.pick(["a", "b", "c"])];
    expect(seq1).toEqual(seq2);

    r1.reset();
    expect(r1.next()).toBe(seq1[0]);
    expect(r1.nextRange(5, 5)).toBe(5);
    expect(r1.nextRange(10, 2)).toBe(10);
    expect(r1.chance(0)).toBe(false);
    expect(r1.chance(1)).toBe(true);
    expect(r1.pick([])).toBeUndefined();

    const unseeded = new SeededRandom(null);
    expect(unseeded.getSeed()).toBeNull();
    const v = unseeded.next();
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThan(1);
    unseeded.reset();
  });

  it("resolves all predefined and custom network profiles and validates inputs", () => {
    expect(NETWORK_PROFILE_NAMES).toEqual([
      "online",
      "fast-4g",
      "regular-4g",
      "3g",
      "slow-3g",
      "offline"
    ]);
    for (const name of NETWORK_PROFILE_NAMES) {
      const p = resolveNetworkProfile(name);
      expect(p.name).toBe(name);
      expect(p).toEqual(NETWORK_PROFILES[name]);
    }
    expect(resolveNetworkProfile(undefined).name).toBe("online");

    const custom = resolveNetworkProfile({
      name: "flaky-edge",
      latencyMs: 120,
      jitterMs: 25,
      timeoutMs: 2000,
      bandwidthBytesPerSec: 16_000,
      intermittentDropProbability: 0.25
    });
    expect(custom).toEqual({
      name: "flaky-edge",
      offline: false,
      requestLatencyMs: 60,
      responseLatencyMs: 60,
      jitterMs: 25,
      timeoutMs: 2000,
      bandwidthBytesPerSec: 16_000,
      intermittentDropProbability: 0.25
    });

    const customDefaultName = resolveNetworkProfile({
      requestLatencyMs: 10,
      responseLatencyMs: 20
    });
    expect(customDefaultName.name).toBe("custom");

    expect(() => resolveNetworkProfile("5g" as never)).toThrow(MockReplayConfigError);
    expect(() => resolveNetworkProfile(123 as never)).toThrow(MockReplayConfigError);
    expect(() => resolveNetworkProfile({ offline: "yes" as never })).toThrow(MockReplayConfigError);
    expect(() => resolveNetworkProfile({ requestLatencyMs: -1 })).toThrow(MockReplayConfigError);
    expect(() => resolveNetworkProfile({ responseLatencyMs: -1 })).toThrow(MockReplayConfigError);
    expect(() => resolveNetworkProfile({ jitterMs: -1 })).toThrow(MockReplayConfigError);
    expect(() => resolveNetworkProfile({ timeoutMs: -1 })).toThrow(MockReplayConfigError);
    expect(() => resolveNetworkProfile({ bandwidthBytesPerSec: -1 })).toThrow(
      MockReplayConfigError
    );
    expect(() => resolveNetworkProfile({ intermittentDropProbability: 1.5 })).toThrow(
      MockReplayConfigError
    );

    expect(estimatePayloadBytes(null)).toBe(0);
    expect(estimatePayloadBytes(undefined)).toBe(0);
    expect(estimatePayloadBytes("hello")).toBe(5);
    expect(estimatePayloadBytes(new Uint8Array([1, 2, 3]))).toBe(3);
    expect(estimatePayloadBytes(new ArrayBuffer(4))).toBe(4);
    expect(estimatePayloadBytes({ a: 1 })).toBe(7);

    const rng = new SeededRandom(7);
    expect(computeSimulatedDelayMs(50, 20, 1000, 500, rng)).toBeGreaterThanOrEqual(530);
    expect(computeSimulatedDelayMs(0, 0, null, 0, rng)).toBe(0);
  });

  it("simulates all 8 malformed response types and realtime event corruptions without mutating originals", () => {
    const base: RecordedResponse = {
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: {
        id: 42,
        title: "Widget",
        enabled: true,
        tags: ["a", "b"],
        meta: { count: 3, empty: null },
        nestedArr: [{ keep: 1, dropMe: 2 }, "plain"]
      },
      contentType: "application/json"
    };

    const invJson = applyMalformedResponse(base, { type: "invalid-json" });
    expect(() => JSON.parse(String(invJson.body))).toThrow();
    expect(applyMalformedResponse(base, { type: "invalid-json", rawBody: "{bad" }).body).toBe(
      "{bad"
    );

    const empty = applyMalformedResponse(base, { type: "empty" });
    expect(empty.body).toBe("");

    const truncRatio = applyMalformedResponse(base, { type: "truncated", truncateRatio: 0.25 });
    expect(String(truncRatio.body).length).toBeLessThan(JSON.stringify(base.body).length);
    const truncBytes = applyMalformedResponse(base, { type: "truncated", truncateBytes: 10 });
    expect(String(truncBytes.body).length).toBe(10);
    const truncEmpty = applyMalformedResponse(
      { ...base, body: null },
      { type: "truncated", truncateBytes: 5 }
    );
    expect(truncEmpty.body).toBe("");
    const truncStr = applyMalformedResponse({ ...base, body: "abcdefghij" }, { type: "truncated" });
    expect(truncStr.body).toBe("abcde");

    const missingExplicit = applyMalformedResponse(base, {
      type: "missing-fields",
      fields: ["title", "dropMe"]
    });
    expect((missingExplicit.body as Record<string, unknown>).title).toBeUndefined();
    expect(
      (
        (missingExplicit.body as Record<string, unknown>).nestedArr as Array<
          Record<string, unknown>
        >
      )[0].dropMe
    ).toBeUndefined();

    const missingDefault = applyMalformedResponse(base, { type: "missing-fields" });
    expect((missingDefault.body as Record<string, unknown>).id).toBeUndefined();

    const missingArray = applyMalformedResponse(
      { ...base, body: [{ a: 1, b: 2 }, "str"] },
      { type: "missing-fields" }
    );
    expect((missingArray.body as unknown[])[0]).toEqual({ b: 2 });
    const missingArrayExplicit = applyMalformedResponse(
      { ...base, body: [{ a: 1, b: 2 }] },
      { type: "missing-fields", fields: ["b"] }
    );
    expect((missingArrayExplicit.body as unknown[])[0]).toEqual({ a: 1 });
    const missingPrim = applyMalformedResponse(
      { ...base, body: "scalar" },
      { type: "missing-fields" }
    );
    expect(missingPrim.body).toEqual({});

    const wrongAll = applyMalformedResponse(base, { type: "wrong-types" });
    const wrongObj = wrongAll.body as Record<string, unknown>;
    expect(typeof wrongObj.id).toBe("string");
    expect(typeof wrongObj.title).toBe("number");
    expect(typeof wrongObj.enabled).toBe("string");
    expect(wrongObj.tags).toEqual({ corruptedArray: true });
    expect(Array.isArray(wrongObj.meta)).toBe(true);
    const wrongNull = applyMalformedResponse(
      { ...base, body: { n: null, nested: { a: 1 } } },
      { type: "wrong-types", fields: ["n", "a"] }
    );
    expect((wrongNull.body as Record<string, unknown>).n).toEqual({
      unexpectedNullReplacement: true
    });
    expect(((wrongNull.body as Record<string, unknown>).nested as Record<string, unknown>).a).toBe(
      "NaN_CORRUPTED"
    );
    const wrongPrim = applyMalformedResponse({ ...base, body: 99 }, { type: "wrong-types" });
    expect(wrongPrim.body).toBe("NaN_CORRUPTED");

    const unexpDefault = applyMalformedResponse(base, { type: "unexpected-structure" });
    expect(Array.isArray(unexpDefault.body)).toBe(true);
    expect((unexpDefault.body as unknown[])[0]).toBe("__unexpected_structure__");
    const unexpArr = applyMalformedResponse(
      { ...base, body: [1, 2] },
      { type: "unexpected-structure" }
    );
    expect(unexpArr.body).toEqual({ unexpectedEnvelope: true, count: 2 });
    const unexpCustom = applyMalformedResponse(base, {
      type: "unexpected-structure",
      payload: [1, 2, 3]
    });
    expect(unexpCustom.body).toEqual([1, 2, 3]);

    const invHdrs = applyMalformedResponse(base, { type: "invalid-headers" });
    expect(invHdrs.headers["x-mrh-malformed-header"]).toBe("corrupted");
    expect(invHdrs.headers["content-encoding"]).toBe("unknown-invalid-codec");
    const customInvHdrs = applyMalformedResponse(base, {
      type: "invalid-headers",
      headers: { "x-corrupt": "bad" }
    });
    expect(customInvHdrs.headers["x-corrupt"]).toBe("bad");

    const unexpCt = applyMalformedResponse(base, { type: "unexpected-content-type" });
    expect(unexpCt.headers["content-type"]).toBe("text/html; charset=utf-8");
    const customCt = applyMalformedResponse(base, {
      type: "unexpected-content-type",
      contentType: "application/xml"
    });
    expect(customCt.headers["content-type"]).toBe("application/xml");

    // Original untouched
    expect((base.body as Record<string, unknown>).title).toBe("Widget");

    // Realtime events
    const rtJson: RealtimeEvent = {
      seq: 1,
      offsetMs: 0,
      type: "message",
      dataType: "text",
      data: JSON.stringify({ event: "tick", price: 100 })
    };
    const rtText: RealtimeEvent = { seq: 2, offsetMs: 10, type: "event", data: "plain-text" };
    const rtBin: RealtimeEvent = {
      seq: 3,
      offsetMs: 20,
      type: "message",
      dataType: "binary",
      data: "AQIDBA=="
    };
    expect(applyMalformedRealtimeEvent(rtBin, { type: "empty" }).data).toBe("");
    expect(applyMalformedRealtimeEvent(rtBin, { type: "truncated" }).data).toBe("AQID");
    expect(applyMalformedRealtimeEvent(rtBin, { type: "invalid-json" })).toEqual(rtBin);
    expect(applyMalformedRealtimeEvent(rtJson, { type: "invalid-json" }).data).toContain(
      "__mrh_corrupted"
    );
    expect(applyMalformedRealtimeEvent(rtJson, { type: "empty" }).data).toBe("");
    expect(applyMalformedRealtimeEvent(rtText, { type: "truncated", truncateBytes: 4 }).data).toBe(
      "plai"
    );
    expect(
      JSON.parse(
        applyMalformedRealtimeEvent(rtJson, { type: "missing-fields", fields: ["price"] }).data!
      )
    ).toEqual({ event: "tick" });
    expect(applyMalformedRealtimeEvent(rtText, { type: "missing-fields" }).data).toBe("{}");
    expect(applyMalformedRealtimeEvent(rtJson, { type: "wrong-types" }).data).toContain(
      "NaN_CORRUPTED"
    );
    expect(applyMalformedRealtimeEvent(rtJson, { type: "unexpected-structure" }).data).toContain(
      "__unexpected_structure__"
    );
    expect(applyMalformedRealtimeEvent(rtJson, { type: "invalid-headers" }).data).toContain("tick");
  });
});

describe("ChaosEngine — Scenarios, HTTP Errors, Network Failures, Recovery & Validation", () => {
  it("validates chaos config and scenario inputs strictly", () => {
    expect(normalizeChaosConfig({}).enabled).toBe(false);
    expect(normalizeChaosConfig({ chaos: true }).enabled).toBe(true);
    expect(() => normalizeChaosConfig({ chaos: "bad" as never })).toThrow(MockReplayConfigError);
    expect(() => normalizeChaosConfig({ chaos: { enabled: "yes" as never } })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeChaosConfig({ chaos: { seed: {} as never } })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeChaosConfig({ chaos: { scenarios: "nope" as never } })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeChaosConfig({ chaos: { onChaosEvent: 123 as never } })).toThrow(
      MockReplayConfigError
    );

    const engine = new ChaosEngine({ enabled: true });
    expect(() => engine.addScenario(null as never)).toThrow(MockReplayConfigError);
    expect(() => engine.addScenario({ name: "", type: "http-error" })).toThrow(
      MockReplayConfigError
    );
    expect(() => engine.addScenario({ name: "a", type: "invalid" as never })).toThrow(
      MockReplayConfigError
    );
    expect(() =>
      engine.addScenario({
        name: "a",
        type: "http-error",
        probability: 2,
        httpError: { status: 500 }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({
        name: "a",
        type: "http-error",
        priority: Number.NaN,
        httpError: { status: 500 }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({
        name: "a",
        type: "http-error",
        durationMs: 0,
        httpError: { status: 500 }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({
        name: "a",
        type: "http-error",
        maxExecutions: 0,
        httpError: { status: 500 }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({
        name: "a",
        type: "http-error",
        url: 123 as never,
        httpError: { status: 500 }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({
        name: "a",
        type: "http-error",
        methods: "GET" as never,
        httpError: { status: 500 }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({
        name: "a",
        type: "http-error",
        protocols: "rest" as never,
        httpError: { status: 500 }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({ name: "a", type: "network-failure", networkFailure: "boom" as never })
    ).toThrow(MockReplayConfigError);
    expect(engine.addScenario({ name: "default-http", type: "http-error" }).httpError?.status).toBe(
      500
    );
    expect(() =>
      engine.addScenario({ name: "a", type: "http-error", httpError: { status: 99 } })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({
        name: "a",
        type: "malformed-response",
        malformed: { type: "bad" as never }
      })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({ name: "a", type: "latency", latency: "bad" as never })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({ name: "a", type: "network-profile", networkProfile: "invalid" as never })
    ).toThrow(MockReplayConfigError);
    expect(() =>
      engine.addScenario({ name: "a", type: "http-error", enabled: "yes" as never })
    ).toThrow(MockReplayConfigError);
    expect(
      engine.addScenario({ name: "default-mal", type: "malformed-response" }).malformed?.type
    ).toBe("invalid-json");
    expect(engine.addScenario({ name: "default-lat", type: "latency" }).latency?.latencyMs).toBe(
      500
    );
    expect(
      engine.addScenario({ name: "default-prof", type: "network-profile" }).networkProfile?.name
    ).toBe("slow-3g");
  });

  it("supports HTTP error injection across all standard codes, consecutiveFailures & recoveryAfter, and scenario CRUD", () => {
    const events: ChaosEvent[] = [];
    const chaos = new ChaosEngine({
      enabled: true,
      seed: "http-errors",
      onChaosEvent: (e) => events.push(e)
    });

    const codes = [400, 401, 403, 404, 408, 429, 500, 502, 503, 504, 418];
    for (const status of codes) {
      chaos.clearScenarios();
      chaos.addScenario({
        name: `err-${status}`,
        url: "/api/test",
        methods: ["GET"],
        protocols: ["rest"],
        type: "http-error",
        httpError: { status, headers: { "x-chaos-id": String(status) } }
      });
      const decision = chaos.evaluateHttp({ method: "GET", url: "/api/test" }, "rest");
      expect(decision.applied).toBe(true);
      expect(decision.httpErrorResponse?.status).toBe(status);
      expect(decision.httpErrorResponse?.headers["x-chaos-id"]).toBe(String(status));
    }

    // Consecutive failures + recovery cycle
    chaos.clearScenarios();
    const sc = chaos.addScenario({
      name: "flaky-circuit",
      url: "/api/checkout",
      type: "http-error",
      httpError: {
        status: 503,
        statusText: "Maintenance",
        body: { retry: true },
        consecutiveFailures: 2,
        recoveryAfter: 1
      }
    });
    expect(chaos.getScenario(sc.id)?.name).toBe("flaky-circuit");
    expect(chaos.getScenario("missing")).toBeNull();

    // 2 failures, 1 recovery pass, then 2 failures again
    expect(
      chaos.evaluateHttp({ method: "POST", url: "/api/checkout" }).httpErrorResponse?.status
    ).toBe(503);
    expect(
      chaos.evaluateHttp({ method: "POST", url: "/api/checkout" }).httpErrorResponse?.status
    ).toBe(503);
    expect(
      chaos.evaluateHttp({ method: "POST", url: "/api/checkout" }).httpErrorResponse
    ).toBeUndefined();
    expect(
      chaos.evaluateHttp({ method: "POST", url: "/api/checkout" }).httpErrorResponse?.status
    ).toBe(503);

    // Without recoveryAfter: stops failing after consecutiveFailures
    chaos.updateScenario(sc.id, {
      httpError: { status: 500, consecutiveFailures: 1 }
    });
    expect(chaos.updateScenario("missing", { name: "x" })).toBeNull();
    expect(
      chaos.evaluateHttp({ method: "POST", url: "/api/checkout" }).httpErrorResponse?.status
    ).toBe(500);
    expect(
      chaos.evaluateHttp({ method: "POST", url: "/api/checkout" }).httpErrorResponse
    ).toBeUndefined();

    // Activate / deactivate / remove / priority / maxExecutions / durationMs
    expect(chaos.deactivateScenario(sc.id)).toBe(true);
    expect(chaos.deactivateScenario("nope")).toBe(false);
    expect(chaos.activateScenario("nope")).toBe(false);
    expect(chaos.activateScenario(sc.id)).toBe(true);
    expect(chaos.removeScenario(sc.id)).toBe(true);
    expect(chaos.removeScenario("nope")).toBe(false);

    // Priority + maxExecutions + durationMs + probability
    chaos.addScenario({
      id: "low-p",
      name: "low-p",
      type: "http-error",
      priority: 1,
      httpError: { status: 500 }
    });
    chaos.addScenario({
      id: "high-p",
      name: "high-p",
      type: "http-error",
      priority: 20,
      maxExecutions: 1,
      httpError: { status: 429 }
    });
    chaos.addScenario({
      id: "prob-zero",
      name: "prob-zero",
      type: "http-error",
      priority: 50,
      probability: 0,
      httpError: { status: 400 }
    });
    expect(chaos.evaluateHttp({ method: "GET", url: "/api/a" }).httpErrorResponse?.status).toBe(
      429
    );
    // High-p exhausted (maxExecutions: 1), so low-p runs next
    expect(chaos.evaluateHttp({ method: "GET", url: "/api/a" }).httpErrorResponse?.status).toBe(
      500
    );

    // Duration expiry
    const nowSpy = vi.spyOn(Date, "now");
    nowSpy.mockReturnValue(10_000);
    chaos.clearScenarios();
    chaos.addScenario({
      name: "short-lived",
      type: "http-error",
      durationMs: 500,
      httpError: { status: 502 }
    });
    nowSpy.mockReturnValue(10_200);
    expect(chaos.evaluateHttp({ method: "GET", url: "/api/b" }).httpErrorResponse?.status).toBe(
      502
    );
    nowSpy.mockReturnValue(10_600);
    expect(chaos.evaluateHttp({ method: "GET", url: "/api/b" }).applied).toBe(false);
    nowSpy.mockRestore();

    // Update with duplicate / disabled / method & protocol mismatch
    chaos.clearScenarios();
    chaos.addScenario({
      id: "scoped",
      name: "scoped",
      url: "/api/only",
      methods: ["POST"],
      protocols: ["graphql"],
      enabled: false,
      type: "http-error",
      httpError: { status: 500 }
    });
    expect(chaos.evaluateHttp({ method: "POST", url: "/api/only" }, "graphql").applied).toBe(false);
    chaos.activateScenario("scoped");
    expect(chaos.evaluateHttp({ method: "GET", url: "/api/only" }, "graphql").applied).toBe(false);
    expect(chaos.evaluateHttp({ method: "POST", url: "/api/other" }, "graphql").applied).toBe(
      false
    );
    expect(chaos.evaluateHttp({ method: "POST", url: "/api/only" }, "rest").applied).toBe(false);
    expect(chaos.evaluateHttp({ method: "POST", url: "/api/only" }, "graphql").applied).toBe(true);

    // Events & stats & reset
    expect(events.length).toBeGreaterThan(0);
    expect(chaos.getEvents(3).length).toBe(3);
    expect(chaos.getEvents().length).toBeGreaterThan(3);
    expect(chaos.getStats().httpErrors).toBeGreaterThan(0);
    chaos.reset();
    expect(chaos.getStats().totalEvaluated).toBe(0);
    expect(chaos.getEvents()).toEqual([]);
  });

  it("supports all network failure types, latency, network-profile scenarios, and deterministic parallel execution", () => {
    const failureTypes = [
      "disconnect",
      "connection-reset",
      "abort",
      "timeout",
      "intermittent",
      "dns-failure",
      "random-network"
    ] as const;

    for (const ft of failureTypes) {
      const c = new ChaosEngine({ enabled: true, seed: 99 });
      c.addScenario({ name: `nf-${ft}`, type: "network-failure", networkFailure: ft });
      const res = c.evaluateHttp({ method: "GET", url: "/api/net" });
      expect(res.applied).toBe(true);
      expect(res.networkError).toBeInstanceOf(MockReplayChaosError);
      expect(res.networkError?.code).toBe("MOCK_REPLAY_CHAOS_ERROR");
    }

    // Network-profile scenario + offline + intermittent drop + latency scenario
    const c2 = new ChaosEngine({ enabled: true, seed: 7 });
    c2.addScenario({
      name: "slow-checkout",
      url: "/api/slow",
      type: "network-profile",
      networkProfile: "slow-3g"
    });
    const slowDecision = c2.evaluateHttp({ method: "GET", url: "/api/slow" });
    expect(slowDecision.applied).toBe(true);
    expect(slowDecision.requestDelayMs).toBeGreaterThan(0);

    c2.clearScenarios();
    c2.setNetworkProfile({ name: "intermittent-net", intermittentDropProbability: 1 });
    const dropDecision = c2.evaluateHttp({ method: "GET", url: "/api/any" });
    expect(dropDecision.networkError?.faultType).toBe("intermittent");

    c2.setNetworkProfile("offline");
    expect(c2.evaluateHttp({ method: "GET", url: "/api/any" }).networkError?.faultType).toBe(
      "disconnect"
    );

    c2.setNetworkProfile("online");
    c2.addScenario({
      name: "lat",
      type: "latency",
      latency: {
        requestLatencyMs: 2,
        responseLatencyMs: 2,
        jitterMs: 0,
        timeoutMs: 20,
        bandwidthBytesPerSec: 100
      }
    });
    const latDecision = c2.evaluateHttp({ method: "GET", url: "/api/lat" });
    expect(latDecision.applied).toBe(true);
    const appliedRes = c2.applyHttpResponseChaos(
      { status: 200, statusText: "OK", headers: {}, body: { payload: "0123456789abcdefghij" } },
      latDecision
    );
    expect(appliedRes.timedOut).toBe(true);

    // Noop apply when not applied
    const noopRes = c2.applyHttpResponseChaos(
      { status: 200, statusText: "OK", headers: {}, body: { ok: true } },
      {
        applied: false,
        requestDelayMs: 0,
        responseDelayMs: 0,
        timeoutMs: null,
        bandwidthBytesPerSec: null,
        jitterMs: 0
      }
    );
    expect(noopRes.timedOut).toBe(false);
    expect(noopRes.extraDelayMs).toBe(0);

    // Realtime evaluation (disabled, network-failure, malformed, latency, offline, profile delay, noop)
    const rtChaos = new ChaosEngine({ enabled: false, seed: 12 });
    expect(rtChaos.evaluateRealtime("websocket", "ws://localhost/ws").applied).toBe(false);
    rtChaos.enable();
    expect(rtChaos.evaluateRealtime("websocket", "ws://localhost/ws").applied).toBe(false);
    rtChaos.addScenario({
      name: "ws-drop",
      type: "network-failure",
      networkFailure: "connection-reset"
    });
    expect(rtChaos.evaluateRealtime("websocket", "ws://localhost/ws").closeCode).toBe(1006);
    rtChaos.clearScenarios();
    rtChaos.addScenario({
      name: "ws-mal",
      type: "malformed-response",
      malformed: { type: "invalid-json" }
    });
    const rtMalDec = rtChaos.evaluateRealtime("sse", "http://localhost/events");
    expect(rtMalDec.malformed?.type).toBe("invalid-json");
    const mutatedBatch = rtChaos.applyRealtimeMalformedEvents(
      [
        { seq: 0, offsetMs: 0, type: "open" },
        { seq: 1, offsetMs: 10, type: "event", data: '{"ok":true}' }
      ],
      rtMalDec.malformed!
    );
    expect(mutatedBatch[0].type).toBe("open");
    expect(mutatedBatch[1].data).toContain("__mrh_corrupted");

    rtChaos.clearScenarios();
    rtChaos.addScenario({ name: "ws-lat", type: "latency", latency: { latencyMs: 5 } });
    expect(rtChaos.evaluateRealtime("websocket", "ws://localhost/ws").delayMs).toBe(5);
    rtChaos.clearScenarios();
    rtChaos.setNetworkProfile("offline");
    expect(rtChaos.evaluateRealtime("sse", "http://localhost/events").networkError).toBeInstanceOf(
      MockReplayChaosError
    );
    rtChaos.setNetworkProfile({ requestLatencyMs: 5, responseLatencyMs: 5 });
    expect(rtChaos.evaluateRealtime("sse", "http://localhost/events").delayMs).toBe(10);

    // Parallel deterministic isolation: two independent engines with same seed produce identical outcomes
    const runSeededSeries = () => {
      const e = new ChaosEngine({
        enabled: true,
        seed: "parallel-determinism",
        scenarios: [
          {
            name: "half-fail",
            type: "network-failure",
            networkFailure: "random-network",
            probability: 0.5
          }
        ]
      });
      return Array.from({ length: 12 }, (_, i) => {
        const d = e.evaluateHttp({ method: "GET", url: `/api/item/${i}` });
        return d.networkError ? d.networkError.faultType : "ok";
      });
    };
    expect(runSeededSeries()).toEqual(runSeededSeries());

    // Cap event history cleanly (> 250 events)
    const heavy = new ChaosEngine({
      enabled: true,
      scenarios: [{ name: "always", type: "http-error", httpError: { status: 500 } }]
    });
    for (let i = 0; i < 260; i++) {
      heavy.evaluateHttp({ method: "GET", url: `/api/e/${i}` });
    }
    expect(heavy.getEvents().length).toBe(250);
    expect(heavy.listNetworkProfiles().length).toBe(6);
  });
});

describe("Chaos Engine Integration Across Fetch, XHR, WebSocket, SSE, Node HTTP & Playwright", () => {
  it("applies chaos across fetch replay, record, passthrough, latency, timeout, and malformed modes", async () => {
    const origFetch = globalThis.fetch;
    const mockLiveFetch = vi.fn(async () => {
      return new Response(JSON.stringify({ live: true, secret: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    });
    globalThis.fetch = mockLiveFetch;
    cleanups.push(() => {
      globalThis.fetch = origFetch;
    });

    const controller = installHarness({
      mode: "replay",
      fixtures: [makeFixture("/api/orders", { id: 1, total: 99 })],
      interceptXHR: false,
      interceptWebSocket: false,
      interceptSSE: false,
      chaos: { enabled: false, seed: 42 }
    });
    cleanups.push(() => controller.uninstall());

    // Chaos disabled -> untouched replay
    expect(controller.isChaosEnabled()).toBe(false);
    const cleanRes = await fetch("/api/orders");
    expect(await cleanRes.json()).toEqual({ id: 1, total: 99 });

    // Enable chaos via controller helpers
    controller.enableChaos();
    expect(controller.isChaosEnabled()).toBe(true);
    controller.setChaosSeed("fetch-seed");
    controller.setNetworkProfile({ requestLatencyMs: 2, responseLatencyMs: 2 });
    expect(controller.getNetworkProfile().requestLatencyMs).toBe(2);

    // HTTP error injection
    const sc = controller.addChaosScenario({
      name: "orders-503",
      url: "/api/orders",
      type: "http-error",
      httpError: { status: 503, body: { error: "down" } }
    });
    expect(controller.listChaosScenarios().length).toBe(1);
    const errRes = await fetch("/api/orders");
    expect(errRes.status).toBe(503);
    expect(await errRes.json()).toEqual({ error: "down" });

    // Network failure injection
    controller.deactivateChaosScenario(sc.id);
    controller.addChaosScenario({
      name: "orders-reset",
      url: "/api/orders",
      type: "network-failure",
      networkFailure: "connection-reset"
    });
    await expect(fetch("/api/orders")).rejects.toThrow(MockReplayChaosError);

    // Malformed replay response (invalid-headers + invalid-json)
    controller.removeChaosScenario("orders-reset");
    controller.addChaosScenario({
      name: "orders-malformed",
      url: "/api/orders",
      type: "malformed-response",
      malformed: { type: "invalid-json" }
    });
    const badRes = await fetch("/api/orders");
    await expect(badRes.json()).rejects.toThrow();

    // Replay timeout
    controller.removeChaosScenario("orders-malformed");
    controller.setNetworkProfile({ requestLatencyMs: 5, responseLatencyMs: 10, timeoutMs: 5 });
    await expect(fetch("/api/orders")).rejects.toThrow(MockReplayChaosError);

    // Record mode chaos: records clean response, delivers malformed response to app
    controller.setMode("record");
    controller.setNetworkProfile("online");
    controller.addChaosScenario({
      name: "rec-mal",
      url: "/api/live-rec",
      type: "malformed-response",
      malformed: { type: "empty" }
    });
    const recRes = await fetch("/api/live-rec");
    expect(await recRes.text()).toBe("");
    // Fixture stored cleanly with automatic sensitive-field sanitization intact!
    expect(
      controller.engine.findMatch({ method: "GET", url: "/api/live-rec" }).entry?.response.body
    ).toEqual({
      live: true,
      secret: "[REDACTED]"
    });

    // Record mode timeout
    controller.removeChaosScenario("rec-mal");
    controller.setNetworkProfile({ responseLatencyMs: 5, timeoutMs: 2 });
    await expect(fetch("/api/live-rec")).rejects.toThrow(MockReplayChaosError);

    // Passthrough mode chaos: malformed + timeout + clean passthrough delay
    controller.setMode("passthrough");
    controller.setNetworkProfile("online");
    controller.addChaosScenario({
      name: "pass-mal",
      url: "/api/pass",
      type: "malformed-response",
      malformed: { type: "unexpected-content-type" }
    });
    const passRes = await fetch("/api/pass");
    expect(passRes.headers.get("content-type")).toBe("text/html; charset=utf-8");

    controller.removeChaosScenario("pass-mal");
    controller.setNetworkProfile({ responseLatencyMs: 5, timeoutMs: 2 });
    await expect(fetch("/api/pass")).rejects.toThrow(MockReplayChaosError);

    controller.setNetworkProfile({ responseLatencyMs: 2 });
    const passOk = await fetch("/api/pass");
    expect(passOk.status).toBe(200);

    controller.activateChaosScenario(sc.id);
    expect(controller.getChaosStats().totalInjected).toBeGreaterThan(0);
    controller.resetChaos();
    controller.disableChaos();
    expect(controller.isChaosEnabled()).toBe(false);
  });

  it("applies chaos to XMLHttpRequest, WebSocket, and SSE browser interceptors", async () => {
    const win = new Window({ url: "http://localhost:3000/" });
    const origXhr = globalThis.XMLHttpRequest;
    const origWs = globalThis.WebSocket;
    const origEs = globalThis.EventSource;
    globalThis.XMLHttpRequest = win.XMLHttpRequest as unknown as typeof XMLHttpRequest;

    class MockNativeWS {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = 1;
      url: string;
      constructor(url: string) {
        this.url = url;
      }
      send() {}
      close() {}
      addEventListener() {}
      removeEventListener() {}
    }
    class MockNativeES {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 2;
      readyState = 1;
      url: string;
      constructor(url: string) {
        this.url = url;
      }
      close() {}
      addEventListener() {}
      removeEventListener() {}
    }
    globalThis.WebSocket = MockNativeWS as unknown as typeof WebSocket;
    globalThis.EventSource = MockNativeES as unknown as typeof EventSource;

    cleanups.push(() => {
      globalThis.XMLHttpRequest = origXhr;
      globalThis.WebSocket = origWs;
      globalThis.EventSource = origEs;
      void win.happyDOM.close();
    });

    const engine = new MockReplayEngine({
      mode: "replay",
      fixtures: [makeFixture("/api/xhr-data", { ok: true })],
      realtime: { timing: "instant" },
      realtimeSessions: [
        {
          id: "ws-1",
          kind: "websocket",
          signature: buildRealtimeSignature("websocket", "ws://localhost/stream"),
          url: "ws://localhost/stream",
          recordedAt: "2026-01-01T00:00:00.000Z",
          durationMs: 10,
          events: [
            { seq: 0, offsetMs: 0, type: "open" },
            { seq: 1, offsetMs: 0, type: "message", dataType: "text", data: '{"msg":"hi"}' }
          ]
        },
        {
          id: "sse-1",
          kind: "sse",
          signature: buildRealtimeSignature("sse", "http://localhost/events"),
          url: "http://localhost/events",
          recordedAt: "2026-01-01T00:00:00.000Z",
          durationMs: 10,
          events: [
            { seq: 0, offsetMs: 0, type: "open" },
            { seq: 1, offsetMs: 0, type: "event", eventType: "message", data: '{"n":1}' }
          ]
        }
      ],
      chaos: { enabled: true }
    });

    const uninstallXhr = installXHRHarness(engine);
    const uninstallWs = installWebSocketHarness(engine);
    const uninstallSse = installSSEHarness(engine);
    cleanups.push(() => {
      uninstallXhr();
      uninstallWs();
      uninstallSse();
    });

    // XHR HTTP error
    engine.addChaosScenario({
      name: "xhr-500",
      url: "/api/xhr-data",
      type: "http-error",
      httpError: { status: 500, body: { boom: true } }
    });
    const xhrStatus = await new Promise<number>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "/api/xhr-data");
      xhr.onload = () => resolve(xhr.status);
      xhr.send();
    });
    expect(xhrStatus).toBe(500);

    // XHR network failure (timeout, abort, error)
    for (const ft of ["timeout", "abort", "disconnect"] as const) {
      engine.chaos.clearScenarios();
      engine.addChaosScenario({ name: `xhr-${ft}`, type: "network-failure", networkFailure: ft });
      const firedEvent = await new Promise<string>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", "/api/xhr-data");
        xhr.ontimeout = () => resolve("timeout");
        xhr.onabort = () => resolve("abort");
        xhr.onerror = () => resolve("error");
        xhr.send();
      });
      expect(firedEvent).toBe(ft === "disconnect" ? "error" : ft);
    }

    // XHR malformed replay + request delay + replay timeout
    engine.chaos.clearScenarios();
    engine.setNetworkProfile({ requestLatencyMs: 2 });
    engine.addChaosScenario({
      name: "xhr-mal",
      type: "malformed-response",
      malformed: { type: "empty" }
    });
    const xhrMalBody = await new Promise<string>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "/api/xhr-data");
      xhr.onload = () => resolve(xhr.responseText);
      xhr.send();
    });
    expect(xhrMalBody).toBe("");

    engine.chaos.clearScenarios();
    engine.setNetworkProfile({ responseLatencyMs: 5, timeoutMs: 2 });
    const xhrTimedOut = await new Promise<boolean>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "/api/xhr-data");
      xhr.ontimeout = () => resolve(true);
      xhr.send();
    });
    expect(xhrTimedOut).toBe(true);

    // WebSocket failure + malformed + delay
    engine.setNetworkProfile("online");
    engine.chaos.clearScenarios();
    engine.addChaosScenario({
      name: "ws-fail",
      type: "network-failure",
      networkFailure: "disconnect"
    });
    const wsFailCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket("ws://localhost/stream");
      ws.onclose = (ev) => resolve(ev.code);
    });
    expect(wsFailCode).toBe(1006);

    engine.chaos.clearScenarios();
    engine.addChaosScenario({
      name: "ws-mal",
      type: "malformed-response",
      malformed: { type: "invalid-json" }
    });
    const wsBadMsg = await new Promise<string>((resolve) => {
      const ws = new WebSocket("ws://localhost/stream");
      ws.onmessage = (ev) => resolve(String(ev.data));
    });
    expect(wsBadMsg).toContain("__mrh_corrupted");

    engine.chaos.clearScenarios();
    engine.setNetworkProfile({ requestLatencyMs: 2 });
    const wsDelayed = await new Promise<string>((resolve) => {
      const ws = new WebSocket("ws://localhost/stream");
      ws.onmessage = (ev) => resolve(String(ev.data));
    });
    expect(wsDelayed).toBe('{"msg":"hi"}');

    // SSE failure + malformed + delay
    engine.setNetworkProfile("online");
    engine.chaos.clearScenarios();
    engine.addChaosScenario({
      name: "sse-fail",
      type: "network-failure",
      networkFailure: "disconnect"
    });
    const sseFailed = await new Promise<boolean>((resolve) => {
      const es = new EventSource("http://localhost/events");
      es.onerror = () => resolve(true);
    });
    expect(sseFailed).toBe(true);

    engine.chaos.clearScenarios();
    engine.addChaosScenario({
      name: "sse-mal",
      type: "malformed-response",
      malformed: { type: "empty" }
    });
    const sseMalData = await new Promise<string>((resolve) => {
      const es = new EventSource("http://localhost/events");
      es.onmessage = (ev) => resolve(String(ev.data));
    });
    expect(sseMalData).toBe("");

    engine.chaos.clearScenarios();
    engine.setNetworkProfile({ requestLatencyMs: 2 });
    const sseDelayed = await new Promise<string>((resolve) => {
      const es = new EventSource("http://localhost/events");
      es.onmessage = (ev) => resolve(String(ev.data));
    });
    expect(sseDelayed).toBe('{"n":1}');
  });

  it("applies chaos to Node.js http/https, ServerHarnessController, VitestHarnessController & PlaywrightHarnessController", async () => {
    // 1. Node HTTP chaos
    const nodeEngine = new MockReplayEngine({
      mode: "replay",
      fixtures: [makeFixture("http://api.local/orders", { id: 10 })],
      chaos: { enabled: true }
    });
    const uninstallNodeHttp = installNodeHttpHarness(nodeEngine);
    cleanups.push(() => uninstallNodeHttp());

    nodeEngine.addChaosScenario({
      name: "node-502",
      url: "/orders",
      type: "http-error",
      httpError: { status: 502, body: { badGateway: true } }
    });
    const node502 = await new Promise<{ status?: number; body: string }>((resolve) => {
      http.get("http://api.local/orders", (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      });
    });
    expect(node502.status).toBe(502);
    expect(JSON.parse(node502.body)).toEqual({ badGateway: true });

    nodeEngine.chaos.clearScenarios();
    nodeEngine.addChaosScenario({
      name: "node-dns",
      type: "network-failure",
      networkFailure: "dns-failure"
    });
    const nodeErr = await new Promise<Error>((resolve) => {
      const req = http.get("http://api.local/orders");
      req.on("error", resolve);
    });
    expect(nodeErr).toBeInstanceOf(MockReplayChaosError);

    nodeEngine.chaos.clearScenarios();
    nodeEngine.setNetworkProfile({ requestLatencyMs: 2, responseLatencyMs: 2 });
    nodeEngine.addChaosScenario({
      name: "node-mal",
      type: "malformed-response",
      malformed: { type: "invalid-headers" }
    });
    const nodeMal = await new Promise<http.IncomingHttpHeaders>((resolve) => {
      http.get("http://api.local/orders", (res) => {
        res.resume();
        res.on("end", () => resolve(res.headers));
      });
    });
    expect(nodeMal["x-mrh-malformed-header"]).toBe("corrupted");
    expect(nodeMal["content-encoding"]).toBe("unknown-invalid-codec");

    nodeEngine.chaos.clearScenarios();
    nodeEngine.setNetworkProfile({ responseLatencyMs: 5, timeoutMs: 2 });
    const nodeTimeout = await new Promise<Error>((resolve) => {
      const req = http.get("http://api.local/orders");
      req.on("error", resolve);
    });
    expect(nodeTimeout).toBeInstanceOf(MockReplayChaosError);

    // Abort during request delay
    nodeEngine.setNetworkProfile({ requestLatencyMs: 50 });
    const abortedReq = http.get("http://api.local/orders");
    abortedReq.abort();
    expect(abortedReq.aborted).toBe(true);

    // 2. ServerHarnessController & VitestHarnessController chaos methods
    const srv = installServerHarness({ mode: "replay", interceptFetch: false });
    cleanups.push(() => srv.uninstall());
    srv.enableChaos();
    expect(srv.isChaosEnabled()).toBe(true);
    srv.setNetworkProfile("fast-4g");
    expect(srv.getNetworkProfile().name).toBe("fast-4g");
    const srvSc = srv.addChaosScenario({
      name: "s1",
      type: "http-error",
      httpError: { status: 500 }
    });
    expect(srv.listChaosScenarios().length).toBe(1);
    srv.deactivateChaosScenario(srvSc.id);
    srv.activateChaosScenario(srvSc.id);
    srv.setChaosSeed(123);
    expect(srv.getChaosStats().seed).toBe(123);
    srv.resetChaos();
    srv.removeChaosScenario(srvSc.id);
    srv.disableChaos();

    const vh = createVitestHarness({
      mode: "replay",
      interceptFetch: false,
      interceptXHR: false,
      interceptWebSocket: false,
      interceptSSE: false
    });
    cleanups.push(() => vh.uninstall());
    vh.enableChaos();
    expect(vh.isChaosEnabled()).toBe(true);
    vh.setNetworkProfile("3g");
    expect(vh.getNetworkProfile().name).toBe("3g");
    const vSc = vh.addChaosScenario({ name: "v1", type: "http-error", httpError: { status: 429 } });
    expect(vh.listChaosScenarios().length).toBe(1);
    vh.deactivateChaosScenario(vSc.id);
    vh.activateChaosScenario(vSc.id);
    vh.setChaosSeed("v");
    expect(vh.getChaosStats().seed).toBe("v");
    vh.resetChaos();
    vh.removeChaosScenario(vSc.id);
    vh.disableChaos();

    // 3. PlaywrightHarnessController chaos (HTTP, SSE, WebSocket)
    let capturedRouteHandler: ((route: PlaywrightRouteLike) => Promise<void> | void) | null = null;
    let capturedWsHandler: ((ws: PlaywrightWebSocketRouteLike) => Promise<void> | void) | null =
      null;
    const mockPwTarget: PlaywrightTargetLike = {
      async route(_url, handler) {
        capturedRouteHandler = handler;
      },
      async unroute() {},
      async routeWebSocket(_url, handler) {
        capturedWsHandler = handler;
      }
    };

    const pw = await attachPlaywrightHarness(mockPwTarget, {
      mode: "replay",
      fixtures: [makeFixture("http://app.local/api/pw", { ok: true })],
      realtimeSessions: [
        {
          id: "pw-sse",
          kind: "sse",
          signature: buildRealtimeSignature("sse", "http://app.local/events"),
          url: "http://app.local/events",
          recordedAt: "2026-01-01T00:00:00.000Z",
          durationMs: 5,
          events: [
            { seq: 0, offsetMs: 0, type: "open" },
            { seq: 1, offsetMs: 0, type: "event", eventType: "update", data: '{"v":1}' }
          ]
        },
        {
          id: "pw-ws",
          kind: "websocket",
          signature: buildRealtimeSignature("websocket", "ws://app.local/ws"),
          url: "ws://app.local/ws",
          recordedAt: "2026-01-01T00:00:00.000Z",
          durationMs: 5,
          events: [
            { seq: 0, offsetMs: 0, type: "open" },
            { seq: 1, offsetMs: 0, type: "message", dataType: "text", data: '{"v":2}' }
          ]
        }
      ]
    });
    cleanups.push(() => pw.detach());

    pw.enableChaos();
    expect(pw.isChaosEnabled()).toBe(true);
    pw.setChaosSeed("pw");
    pw.setNetworkProfile({ requestLatencyMs: 2 });
    expect(pw.getNetworkProfile().requestLatencyMs).toBe(2);

    const makeRoute = (url: string, headers: Record<string, string> = {}) => {
      const calls = {
        aborted: [] as string[],
        fulfilled: [] as Array<Record<string, unknown>>,
        continued: 0
      };
      const route: PlaywrightRouteLike = {
        request: () => ({
          url: () => url,
          method: () => "GET",
          headers: () => headers,
          postData: () => null
        }),
        continue: async () => {
          calls.continued += 1;
        },
        abort: async (code = "failed") => {
          calls.aborted.push(code);
        },
        fulfill: async (opts) => {
          calls.fulfilled.push(opts as Record<string, unknown>);
        },
        fetch: async () => ({
          status: () => 200,
          statusText: () => "OK",
          headers: () => ({ "content-type": "application/json" }),
          text: async () => '{"live":true}'
        })
      };
      return { route, calls };
    };

    // HTTP error via Playwright
    const pwSc = pw.addChaosScenario({
      name: "pw-503",
      url: "/api/pw",
      type: "http-error",
      httpError: { status: 503, body: { err: true } }
    });
    expect(pw.listChaosScenarios().length).toBe(1);
    const r503 = makeRoute("http://app.local/api/pw");
    await capturedRouteHandler!(r503.route);
    expect(r503.calls.fulfilled[0].status).toBe(503);

    // Network failure abort mapping
    pw.deactivateChaosScenario(pwSc.id);
    for (const [ft, expectedAbort] of [
      ["connection-reset", "connectionreset"],
      ["timeout", "timedout"],
      ["dns-failure", "namenotresolved"],
      ["disconnect", "internetdisconnected"],
      ["abort", "failed"]
    ] as const) {
      pw.engine.chaos.clearScenarios();
      pw.addChaosScenario({ name: `pw-${ft}`, type: "network-failure", networkFailure: ft });
      const rNet = makeRoute("http://app.local/api/pw");
      await capturedRouteHandler!(rNet.route);
      expect(rNet.calls.aborted[0]).toBe(expectedAbort);
    }

    // Replay malformed + timeout
    pw.engine.chaos.clearScenarios();
    pw.setNetworkProfile("online");
    pw.addChaosScenario({
      name: "pw-mal",
      type: "malformed-response",
      malformed: { type: "invalid-headers" }
    });
    const rMal = makeRoute("http://app.local/api/pw");
    await capturedRouteHandler!(rMal.route);
    expect(
      (rMal.calls.fulfilled[0].headers as Record<string, string>)["x-mrh-malformed-header"]
    ).toBe("corrupted");

    pw.engine.chaos.clearScenarios();
    pw.setNetworkProfile({ responseLatencyMs: 5, timeoutMs: 2 });
    const rTo = makeRoute("http://app.local/api/pw");
    await capturedRouteHandler!(rTo.route);
    expect(rTo.calls.aborted[0]).toBe("timedout");

    // Record mode Playwright malformed + timeout
    pw.setMode("record");
    pw.setNetworkProfile("online");
    pw.addChaosScenario({
      name: "pw-rec-mal",
      type: "malformed-response",
      malformed: { type: "empty" }
    });
    const rRecMal = makeRoute("http://app.local/api/live-pw");
    await capturedRouteHandler!(rRecMal.route);
    expect(rRecMal.calls.fulfilled[0].body).toBe("");

    pw.engine.chaos.clearScenarios();
    pw.setNetworkProfile({ responseLatencyMs: 5, timeoutMs: 2 });
    const rRecTo = makeRoute("http://app.local/api/live-pw");
    await capturedRouteHandler!(rRecTo.route);
    expect(rRecTo.calls.aborted[0]).toBe("timedout");

    // SSE chaos via Playwright (malformed + delay + abort)
    pw.setMode("replay");
    pw.setNetworkProfile({ requestLatencyMs: 2 });
    pw.addChaosScenario({
      name: "pw-sse-mal",
      type: "malformed-response",
      malformed: { type: "empty" }
    });
    const rSseMal = makeRoute("http://app.local/events", { accept: "text/event-stream" });
    await capturedRouteHandler!(rSseMal.route);
    expect(rSseMal.calls.fulfilled[0].status).toBe(200);

    pw.engine.chaos.clearScenarios();
    pw.addChaosScenario({
      name: "pw-sse-drop",
      type: "network-failure",
      networkFailure: "disconnect"
    });
    const rSseDrop = makeRoute("http://app.local/events", { accept: "text/event-stream" });
    await capturedRouteHandler!(rSseDrop.route);
    expect(rSseDrop.calls.aborted[0]).toBe("internetdisconnected");

    // WS chaos via Playwright (close 1006 + malformed + delay)
    const wsClosed: Array<{ code?: number; reason?: string }> = [];
    const wsSent: Array<string | Uint8Array> = [];
    const makeWsRoute = (): PlaywrightWebSocketRouteLike => ({
      url: () => "ws://app.local/ws",
      send: (d) => wsSent.push(d),
      onMessage: () => {},
      onClose: () => {},
      close: (o) => {
        wsClosed.push(o ?? {});
      },
      connectToServer: () => ({ send() {}, onMessage() {}, onClose() {}, close() {} })
    });

    await capturedWsHandler!(makeWsRoute());
    expect(wsClosed[0].code).toBe(1006);

    pw.engine.chaos.clearScenarios();
    pw.setNetworkProfile({ requestLatencyMs: 2 });
    pw.addChaosScenario({
      name: "pw-ws-mal",
      type: "malformed-response",
      malformed: { type: "invalid-json" }
    });
    await capturedWsHandler!(makeWsRoute());
    await new Promise((r) => setTimeout(r, 20));
    expect(String(wsSent[0])).toContain("__mrh_corrupted");

    pw.activateChaosScenario("pw-ws-mal");
    pw.removeChaosScenario("pw-ws-mal");
    expect(pw.getChaosStats().totalInjected).toBeGreaterThan(0);
    pw.resetChaos();
    pw.disableChaos();
  });

  it("covers bandwidth-induced response timeouts, synchronous XHR chaos, WS stop, and ChaosEngine edge paths", async () => {
    // 1. ChaosEngine edge paths: disabled evaluateHttp, replace existing id, clearEvents, full updateScenario,
    //    latency timeout, latency with latencyMs & empty latency, realtime intermittent & network-profile & latency
    const ce = new ChaosEngine({ enabled: false, seed: "edge" });
    expect(ce.evaluateHttp({ method: "GET", url: "/api/off" }).applied).toBe(false);
    ce.enable();
    ce.addScenario({ id: "dup", name: "first", type: "http-error", httpError: { status: 500 } });
    ce.addScenario({ id: "dup", name: "replaced", type: "http-error", httpError: { status: 503 } });
    expect(ce.getScenario("dup")?.name).toBe("replaced");
    ce.updateScenario("dup", {
      description: "updated desc",
      url: [/\/api\/u/],
      methods: ["POST"],
      protocols: ["rest"],
      type: "latency",
      probability: 0.9,
      priority: 5,
      durationMs: 5000,
      maxExecutions: 10,
      latency: { latencyMs: 40, jitterMs: 0, timeoutMs: 10 }
    });
    const latTo = ce.evaluateHttp({ method: "POST", url: "/api/u" }, "rest");
    expect(latTo.networkError?.faultType).toBe("timeout");

    // Latency scenario with default 0s
    ce.clearScenarios();
    ce.addScenario({ name: "zero-lat", type: "latency", latency: {} });
    expect(ce.evaluateHttp({ method: "GET", url: "/api/z" }).requestDelayMs).toBe(0);

    // Realtime: network-profile scenario, intermittent drop, latency with req/res, and malformed undefined data
    ce.clearScenarios();
    ce.addScenario({ name: "rt-prof", type: "network-profile", networkProfile: "fast-4g" });
    expect(ce.evaluateRealtime("sse", "http://localhost/e").delayMs).toBeGreaterThan(0);

    // Default ChaosEngine(), default networkFailure, malformed fields+headers, empty statusText, recoveryAfter=2, empty rt latency, omitted method
    const defCe = new ChaosEngine();
    expect(defCe.isEnabled()).toBe(false);
    expect(normalizeChaosConfig().enabled).toBe(false);
    defCe.enable();
    defCe.addScenario({ name: "def-nf", type: "network-failure" });
    expect(defCe.evaluateHttp({ url: "/api/nomethod" }).networkError?.faultType).toBe("disconnect");
    defCe.clearScenarios();
    defCe.addScenario({
      name: "mal-fh",
      type: "malformed-response",
      malformed: { type: "invalid-headers", fields: ["a"], headers: { "x-m": "1" } }
    });
    expect(defCe.evaluateHttp({ method: "GET", url: "/api/m" }).malformed?.fields).toEqual(["a"]);
    defCe.clearScenarios();
    defCe.addScenario({
      name: "recov2",
      type: "http-error",
      httpError: { status: 503, statusText: "", consecutiveFailures: 1, recoveryAfter: 2 }
    });
    expect(defCe.evaluateHttp({ method: "GET", url: "/api/r" }).httpErrorResponse?.status).toBe(
      503
    );
    expect(defCe.evaluateHttp({ method: "GET", url: "/api/r" }).httpErrorResponse).toBeUndefined();
    expect(defCe.evaluateHttp({ method: "GET", url: "/api/r" }).httpErrorResponse).toBeUndefined();
    expect(defCe.evaluateHttp({ method: "GET", url: "/api/r" }).httpErrorResponse?.status).toBe(
      503
    );
    defCe.clearScenarios();
    defCe.addScenario({ name: "rt-lat-empty", type: "latency", latency: {} });
    expect(defCe.evaluateRealtime("websocket", "ws://localhost/w").delayMs).toBe(0);
    // Network-profile scenario with offline -> covers matchedState present on profile failure
    defCe.clearScenarios();
    defCe.addScenario({ name: "prof-off", type: "network-profile", networkProfile: "offline" });
    expect(defCe.evaluateHttp({ method: "GET", url: "/api/off" }).scenarioName).toBe("prof-off");
    expect(defCe.evaluateRealtime("websocket", "ws://localhost/off").scenarioName).toBe("prof-off");

    ce.clearScenarios();
    ce.setNetworkProfile({ intermittentDropProbability: 1 });
    expect(ce.evaluateRealtime("websocket", "ws://localhost/w").networkError?.faultType).toBe(
      "intermittent"
    );

    ce.setNetworkProfile("online");
    ce.addScenario({
      name: "rt-lat",
      type: "latency",
      latency: { requestLatencyMs: 3, responseLatencyMs: 4 }
    });
    expect(ce.evaluateRealtime("websocket", "ws://localhost/w").delayMs).toBe(7);

    // clearEvents & MockReplayChaosError with status
    ce.clearEvents();
    expect(ce.getEvents()).toEqual([]);
    const statusErr = new MockReplayChaosError("injected 503", {
      faultType: "http-error",
      url: "/api/x",
      status: 503
    });
    expect(statusErr.status).toBe(503);

    // Malformed corruptFieldTypes keeping non-targeted sibling field + realtime undefined data
    const partialWrong = applyMalformedResponse(
      { status: 200, statusText: "OK", headers: {}, body: { keep: 1, corrupt: 2 } },
      { type: "wrong-types", fields: ["corrupt"] }
    );
    expect((partialWrong.body as Record<string, unknown>).keep).toBe(1);
    expect(
      applyMalformedRealtimeEvent({ seq: 1, offsetMs: 0, type: "message" }, { type: "empty" }).data
    ).toBe("");

    // 2. Fetch bandwidth-induced response timeout in replay, record, and passthrough + 204 passthrough
    const origFetch = globalThis.fetch;
    let statusToReturn = 200;
    globalThis.fetch = vi.fn(async () => {
      if (statusToReturn === 204) return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ payload: "0123456789abcdefghijklmnopqrstuvwxyz" }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    });
    cleanups.push(() => {
      globalThis.fetch = origFetch;
    });

    const bwProfile = {
      requestLatencyMs: 0,
      responseLatencyMs: 2,
      timeoutMs: 10,
      bandwidthBytesPerSec: 100
    };
    const fetchHarness = installHarness({
      mode: "replay",
      fixtures: [makeFixture("/api/bw", { payload: "0123456789abcdefghijklmnopqrstuvwxyz" })],
      interceptXHR: false,
      interceptWebSocket: false,
      interceptSSE: false,
      chaos: { enabled: true, networkProfile: bwProfile }
    });
    cleanups.push(() => fetchHarness.uninstall());

    await expect(fetch("/api/bw")).rejects.toThrow(MockReplayChaosError);

    fetchHarness.setMode("record");
    await expect(fetch("/api/bw-rec")).rejects.toThrow(MockReplayChaosError);

    fetchHarness.setMode("passthrough");
    await expect(fetch("/api/bw-pass")).rejects.toThrow(MockReplayChaosError);

    statusToReturn = 204;
    fetchHarness.setNetworkProfile({ responseLatencyMs: 1 });
    const pass204 = await fetch("/api/bw-204");
    expect(pass204.status).toBe(204);

    // 3. XHR bandwidth-induced replay timeout + synchronous XHR chaos failure
    const win = new Window({ url: "http://localhost/" });
    const origXhr = globalThis.XMLHttpRequest;
    const origWs = globalThis.WebSocket;
    globalThis.XMLHttpRequest = win.XMLHttpRequest as unknown as typeof XMLHttpRequest;
    class DummyWS {
      static OPEN = 1;
      readyState = 1;
      send() {}
      close() {}
      addEventListener() {}
      removeEventListener() {}
    }
    globalThis.WebSocket = DummyWS as unknown as typeof WebSocket;
    cleanups.push(() => {
      globalThis.XMLHttpRequest = origXhr;
      globalThis.WebSocket = origWs;
      void win.happyDOM.close();
    });

    const xhrEngine = new MockReplayEngine({
      mode: "replay",
      fixtures: [makeFixture("/api/xhr-bw", { payload: "0123456789abcdefghijklmnopqrstuvwxyz" })],
      chaos: { enabled: true, networkProfile: bwProfile }
    });
    const unXhr = installXHRHarness(xhrEngine);
    const unWs = installWebSocketHarness(xhrEngine);
    cleanups.push(() => {
      unXhr();
      unWs();
    });

    const xhrBwTo = await new Promise<boolean>((resolve) => {
      const x = new XMLHttpRequest();
      x.open("GET", "/api/xhr-bw");
      x.ontimeout = () => resolve(true);
      x.send();
    });
    expect(xhrBwTo).toBe(true);

    // Synchronous XHR network failure
    xhrEngine.setNetworkProfile("offline");
    let syncErrFired = false;
    const syncXhr = new XMLHttpRequest();
    syncXhr.open("GET", "/api/xhr-bw", false);
    syncXhr.onerror = () => {
      syncErrFired = true;
    };
    syncXhr.send();
    expect(syncErrFired).toBe(true);

    // WS chaos failure stopped immediately before timer fires (covers handle.stop/close)
    const wsObj = new WebSocket("ws://localhost/early-stop");
    expect(wsObj.readyState).toBe(0);
    for (const h of xhrEngine.getActiveConnections()) {
      h.close();
    }

    // 4. Playwright bandwidth-induced replay & record timeout, SSE delay, WS delay, and ABORT_ERR mapping
    let pwHttpHandler: ((route: PlaywrightRouteLike) => Promise<void> | void) | null = null;
    let pwWsHandler: ((ws: PlaywrightWebSocketRouteLike) => Promise<void> | void) | null = null;
    const pwTarget: PlaywrightTargetLike = {
      async route(_u, h) {
        pwHttpHandler = h;
      },
      async unroute() {},
      async routeWebSocket(_u, h) {
        pwWsHandler = h;
      }
    };
    const pw2 = await attachPlaywrightHarness(pwTarget, {
      mode: "replay",
      fixtures: [
        makeFixture("http://app.local/bw", { payload: "0123456789abcdefghijklmnopqrstuvwxyz" })
      ],
      realtimeSessions: [
        {
          id: "s-del",
          kind: "sse",
          signature: buildRealtimeSignature("sse", "http://app.local/sse-del"),
          url: "http://app.local/sse-del",
          recordedAt: "2026-01-01T00:00:00.000Z",
          durationMs: 5,
          events: [
            { seq: 0, offsetMs: 0, type: "open" },
            { seq: 1, offsetMs: 0, type: "event", eventType: "message", data: "ok" }
          ]
        },
        {
          id: "w-del",
          kind: "websocket",
          signature: buildRealtimeSignature("websocket", "ws://app.local/ws-del"),
          url: "ws://app.local/ws-del",
          recordedAt: "2026-01-01T00:00:00.000Z",
          durationMs: 5,
          events: [
            { seq: 0, offsetMs: 0, type: "open" },
            { seq: 1, offsetMs: 0, type: "message", dataType: "text", data: "hi" }
          ]
        }
      ],
      chaos: { enabled: true, networkProfile: bwProfile }
    });
    cleanups.push(() => pw2.detach());

    const mkRoute = (url: string, headers: Record<string, string> = {}) => {
      const aborted: string[] = [];
      const fulfilled: unknown[] = [];
      const route: PlaywrightRouteLike = {
        request: () => ({
          url: () => url,
          method: () => "GET",
          headers: () => headers,
          postData: () => null
        }),
        continue: async () => {},
        abort: async (c = "failed") => {
          aborted.push(c);
        },
        fulfill: async (o) => {
          fulfilled.push(o);
        },
        fetch: async () => ({
          status: () => 200,
          statusText: () => "OK",
          headers: () => ({ "content-type": "application/json" }),
          text: async () => JSON.stringify({ payload: "0123456789abcdefghijklmnopqrstuvwxyz" })
        })
      };
      return { route, aborted, fulfilled };
    };

    const pwRepTo = mkRoute("http://app.local/bw");
    await pwHttpHandler!(pwRepTo.route);
    expect(pwRepTo.aborted[0]).toBe("timedout");

    pw2.setMode("record");
    const pwRecTo = mkRoute("http://app.local/bw-rec");
    await pwHttpHandler!(pwRecTo.route);
    expect(pwRecTo.aborted[0]).toBe("timedout");

    // SSE & WS delayMs > 0 without scenario
    pw2.setMode("replay");
    pw2.setNetworkProfile({ requestLatencyMs: 2 });
    const pwSseDel = mkRoute("http://app.local/sse-del", { accept: "text/event-stream" });
    await pwHttpHandler!(pwSseDel.route);
    expect(pwSseDel.fulfilled.length).toBe(1);

    const wsDelSent: unknown[] = [];
    await pwWsHandler!({
      url: () => "ws://app.local/ws-del",
      send: (d) => wsDelSent.push(d),
      onMessage: () => {},
      onClose: () => {},
      close: () => {},
      connectToServer: () => ({ send() {}, onMessage() {}, onClose() {}, close() {} })
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(wsDelSent[0]).toBe("hi");

    // ABORT_ERR mapping on Playwright
    const origEval = pw2.engine.evaluateHttpChaos.bind(pw2.engine);
    vi.spyOn(pw2.engine, "evaluateHttpChaos").mockReturnValueOnce({
      ...origEval({ method: "GET", url: "http://app.local/bw" }),
      applied: true,
      requestDelayMs: 0,
      networkError: new MockReplayChaosError("aborted", {
        faultType: "abort",
        failureCode: "ABORT_ERR",
        url: "http://app.local/bw"
      })
    });
    const pwAbort = mkRoute("http://app.local/bw");
    await pwHttpHandler!(pwAbort.route);
    expect(pwAbort.aborted[0]).toBe("aborted");

    // 5. Node HTTP replay bandwidth timeout
    const nodeBwEngine = new MockReplayEngine({
      mode: "replay",
      fixtures: [
        makeFixture("http://bw.local/item", { payload: "0123456789abcdefghijklmnopqrstuvwxyz" })
      ],
      chaos: { enabled: true, networkProfile: bwProfile }
    });
    const unNode = installNodeHttpHarness(nodeBwEngine);
    cleanups.push(() => unNode());
    const nodeBwErr = await new Promise<Error>((resolve) => {
      const req = http.get("http://bw.local/item");
      req.on("error", resolve);
    });
    expect(nodeBwErr).toBeInstanceOf(MockReplayChaosError);
  });
});
