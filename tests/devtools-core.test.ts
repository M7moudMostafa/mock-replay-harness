import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installDevToolsBridge } from "../src/browser/devtools.js";
import { installHarness } from "../src/browser/index.js";
import { normalizeDevToolsConfig } from "../src/core/config.js";
import {
  ActivityMonitor,
  DEVTOOLS_CHANNEL,
  DEVTOOLS_PROTOCOL_VERSION,
  LiveOverrideStore,
  compareJsonValues,
  compareRequests,
  compareResponses,
  createDevToolsController,
  isDevToolsMessage,
  validateDevToolsRequest,
  type DevToolsEventMessage,
  type DevToolsStoreAdapter
} from "../src/core/devtools/index.js";
import { MockReplayEngine } from "../src/core/engine.js";
import { createSanitizer } from "../src/core/sanitizer.js";
import { getFixtureIdentityKey } from "../src/core/strict.js";
import {
  MockReplayConfigError,
  type FixtureEntry,
  type RealtimeSessionRecord
} from "../src/core/types.js";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function makeEntry(
  url = "/api/users",
  body: unknown = { id: 1, name: "Ada", token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig" }
): FixtureEntry {
  return {
    signature: `GET::${url}::null`,
    recordedAt: "2026-01-01T00:00:00.000Z",
    durationMs: 12,
    request: {
      method: "GET",
      url,
      headers: { authorization: "Bearer super-secret-jwt" },
      body: null
    },
    response: {
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json", "set-cookie": "sid=secret" },
      body,
      contentType: "application/json"
    }
  };
}

function makeReq(
  action: string,
  payload?: Record<string, unknown>,
  extra: Record<string, unknown> = {}
) {
  return {
    channel: DEVTOOLS_CHANNEL,
    protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
    type: "request",
    id: `req-${action}-${Math.random().toString(36).slice(2, 7)}`,
    action,
    ...(payload !== undefined ? { payload } : {}),
    ...extra
  };
}

describe("DevTools Core — Diff Comparator, Live Overrides, Activity Monitor & Config", () => {
  it("validates DevTools options cleanly", () => {
    expect(normalizeDevToolsConfig({})).toEqual({
      enabled: false,
      maxActivityEntries: 500,
      allowPersistentSaves: false
    });
    expect(normalizeDevToolsConfig({ devtools: true }).enabled).toBe(true);
    expect(
      normalizeDevToolsConfig({
        devtools: {
          enabled: true,
          maxActivityEntries: 100,
          allowPersistentSaves: true,
          authToken: "tok"
        }
      })
    ).toEqual({
      enabled: true,
      maxActivityEntries: 100,
      allowPersistentSaves: true,
      authToken: "tok"
    });
    expect(() => normalizeDevToolsConfig({ devtools: "bad" as never })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeDevToolsConfig({ devtools: { enabled: 1 as never } })).toThrow(
      MockReplayConfigError
    );
    expect(() => normalizeDevToolsConfig({ devtools: { maxActivityEntries: 0 } })).toThrow(
      MockReplayConfigError
    );
    expect(() =>
      normalizeDevToolsConfig({ devtools: { allowPersistentSaves: "no" as never } })
    ).toThrow(MockReplayConfigError);
    expect(() => normalizeDevToolsConfig({ devtools: { authToken: 42 as never } })).toThrow(
      MockReplayConfigError
    );
  });

  it("compares JSON values, HTTP requests, and HTTP responses accurately", () => {
    expect(compareJsonValues({ a: 1 }, { a: 1 }).equal).toBe(true);

    const diff = compareJsonValues(
      { a: 1, removed: true, list: [1, 2, 3], nested: { x: "old" } },
      { a: 2, added: "new", list: [1, 9], nested: { x: "new", y: 4 } }
    );
    expect(diff.equal).toBe(false);
    expect(diff.summary.added).toBe(2);
    expect(diff.summary.removed).toBe(2);
    expect(diff.summary.changed).toBe(3);

    const arrAdded = compareJsonValues([1], [1, 2]);
    expect(arrAdded.entries).toEqual([{ path: "$[1]", kind: "added", after: 2 }]);

    const reqDiff = compareRequests(
      { method: "get", url: "/api/a", headers: { "X-Id": "1" }, body: null },
      { method: "POST", url: "/api/b", headers: { "x-id": "2" }, body: { k: 1 } }
    );
    expect(reqDiff.equal).toBe(false);
    expect(reqDiff.entries.some((e) => e.path === "$.method")).toBe(true);

    const resDiff = compareResponses(
      { status: 200, headers: { "x-a": "1" }, body: { ok: true } },
      {
        status: 201,
        statusText: "Created",
        headers: { "x-a": "1", "x-b": "2" },
        body: { ok: false }
      }
    );
    expect(resDiff.equal).toBe(false);
    expect(resDiff.summary.added).toBe(1);
    expect(resDiff.summary.changed).toBe(3);
  });

  it("applies non-destructive live overrides and restores originals cleanly", () => {
    const store = new LiveOverrideStore();
    const original = makeEntry("/api/profile", { name: "Ada", role: "user" });
    const key = getFixtureIdentityKey(original);

    expect(store.hasOverride(key)).toBe(false);
    expect(store.getOverride(key)).toBeNull();
    expect(store.applyOverride(original).overridden).toBe(false);

    store.setOverride(key, original.signature, { status: 202, statusText: "Accepted" });
    store.setOverride(key, original.signature, {
      headers: { "x-custom": "1" },
      body: { name: "Ada", role: "admin" },
      contentType: "application/json"
    });
    expect(store.hasOverride(key)).toBe(true);
    expect(store.listOverrides().length).toBe(1);

    const applied = store.applyOverride(original);
    expect(applied.overridden).toBe(true);
    expect(applied.entry.response.status).toBe(202);
    expect(applied.entry.response.statusText).toBe("Accepted");
    expect(applied.entry.response.headers["x-mock-replay-override"]).toBe("true");
    expect(applied.entry.response.body).toEqual({ name: "Ada", role: "admin" });
    // Original completely untouched
    expect(original.response.status).toBe(200);
    expect((original.response.body as Record<string, unknown>).role).toBe("user");

    // Partial override preserving original headers/body
    const partialEntry = makeEntry("/api/partial", { x: 1 });
    const pKey = getFixtureIdentityKey(partialEntry);
    store.setOverride(pKey, partialEntry.signature, { status: 418 });
    const partialApplied = store.applyOverride(partialEntry);
    expect(partialApplied.entry.response.status).toBe(418);
    expect(partialApplied.entry.response.body).toEqual({ x: 1 });

    expect(store.restoreOverride(key)).toBe(true);
    expect(store.hasOverride(key)).toBe(false);
    store.restoreAll();
    expect(store.listOverrides()).toEqual([]);
  });

  it("records sanitized bounded activity events and isolates subscriber failures", () => {
    const sanitizer = createSanitizer();
    const monitor = new ActivityMonitor({ maxEntries: 3, sanitizer });
    const rawMonitor = new ActivityMonitor();

    const received: string[] = [];
    const unsub = monitor.subscribe((ev) => received.push(ev.id));
    monitor.subscribe(() => {
      throw new Error("boom subscriber");
    });

    monitor.record({
      kind: "replay",
      protocol: "rest",
      method: "GET",
      url: "http://localhost/api/users?token=secret123",
      status: 200,
      signature: "sig-1",
      request: {
        method: "GET",
        url: "http://localhost/api/users?token=secret123",
        headers: { authorization: "Bearer my-secret" },
        body: { password: "pw" }
      },
      response: {
        status: 200,
        headers: { "set-cookie": "s=1" },
        body: { apiKey: "k123" }
      }
    });
    monitor.record({
      kind: "chaos",
      protocol: "graphql",
      method: "POST",
      url: "/graphql",
      status: 503,
      chaosScenario: "gql-outage",
      error: "Bearer leaked-token failed"
    });
    monitor.record({
      kind: "miss",
      protocol: "rest",
      method: "DELETE",
      url: "/api/missing",
      error: "Not found"
    });
    monitor.record({
      kind: "strict-violation",
      protocol: "rest",
      method: "POST",
      url: "/api/strict",
      error: "Unexpected request"
    });

    // Ring buffer evicted first entry
    expect(monitor.size()).toBe(3);
    expect(received.length).toBe(4);
    expect(monitor.getEvents({ kind: "chaos" })[0].error).not.toContain("leaked-token");
    expect(monitor.getEvents({ protocol: "graphql" }).length).toBe(1);
    expect(monitor.getEvents({ method: "delete" }).length).toBe(1);
    expect(monitor.getEvents({ status: 503 }).length).toBe(1);
    expect(monitor.getEvents({ chaosOnly: true }).length).toBe(1);
    expect(monitor.getEvents({ errorsOnly: true }).length).toBe(3);
    expect(monitor.getEvents({ search: "gql-outage" }).length).toBe(1);
    expect(monitor.getEvents({ limit: 1 }).length).toBe(1);

    rawMonitor.record({
      kind: "record",
      protocol: "rest",
      url: "/api/raw",
      request: { method: "GET", url: "/api/raw", headers: {}, body: null },
      response: { status: 200, headers: {}, body: { ok: true } }
    });
    expect(rawMonitor.size()).toBe(1);

    unsub();
    monitor.clear();
    expect(monitor.size()).toBe(0);
  });
});

describe("DevTools Protocol Controller & Browser PostMessage Bridge", () => {
  it("validates protocol boundaries and executes all 26 DevTools actions securely", () => {
    expect(isDevToolsMessage(null)).toBe(false);
    expect(isDevToolsMessage({ channel: DEVTOOLS_CHANNEL })).toBe(true);
    expect(validateDevToolsRequest("nope").valid).toBe(false);
    expect(validateDevToolsRequest({ channel: "wrong", type: "request", id: "1" }).valid).toBe(
      false
    );
    expect(
      validateDevToolsRequest({
        channel: DEVTOOLS_CHANNEL,
        type: "request",
        id: "1",
        protocolVersion: 99
      }).valid
    ).toBe(false);
    expect(
      validateDevToolsRequest({
        channel: DEVTOOLS_CHANNEL,
        type: "request",
        id: "",
        protocolVersion: 1
      }).valid
    ).toBe(false);
    expect(
      validateDevToolsRequest({
        channel: DEVTOOLS_CHANNEL,
        type: "request",
        id: "1",
        protocolVersion: 1,
        action: "execShell"
      }).valid
    ).toBe(false);
    expect(
      validateDevToolsRequest({
        channel: DEVTOOLS_CHANNEL,
        type: "request",
        id: "1",
        protocolVersion: 1,
        action: "ping",
        payload: "not-an-object"
      }).valid
    ).toBe(false);

    const entry = makeEntry("/api/users", { id: 1, name: "Ada" });
    const rtSession: RealtimeSessionRecord = {
      id: "rt-1",
      kind: "websocket",
      signature: "WS::ws://localhost/ws",
      url: "ws://localhost/ws",
      recordedAt: "2026-01-01T00:00:00.000Z",
      durationMs: 5,
      events: [{ seq: 0, offsetMs: 0, type: "open" }]
    };

    const savedToStore: FixtureEntry[] = [];
    const removedFromStore: string[] = [];
    const savedRtToStore: RealtimeSessionRecord[] = [];
    const mockStore: DevToolsStoreAdapter = {
      save: (e) => savedToStore.push(e),
      remove: (sig) => {
        removedFromStore.push(sig);
        return true;
      },
      saveRealtimeSession: (s) => savedRtToStore.push(s)
    };

    const engine = new MockReplayEngine({
      mode: "replay",
      fixtures: [entry],
      realtimeSessions: [rtSession]
    });

    const controller = createDevToolsController(engine, {
      store: mockStore,
      allowPersistentSaves: true,
      authToken: "secret-token",
      appInfo: { name: "Test App", url: "http://localhost:3000", runtime: "node" }
    });

    const events: DevToolsEventMessage[] = [];
    const unsub = controller.subscribe((ev) => events.push(ev));
    controller.subscribe(() => {
      throw new Error("subscriber failure");
    });

    // Reject missing/wrong token
    expect(controller.handleMessage(makeReq("ping")).error?.code).toBe("UNAUTHORIZED");
    expect(controller.handleMessage(makeReq("ping", {}, { token: "wrong" })).error?.code).toBe(
      "UNAUTHORIZED"
    );

    const call = (action: string, payload?: Record<string, unknown>) =>
      controller.handleMessage(makeReq(action, payload, { token: "secret-token" }));

    // ping, getStatus, setMode, setScenario
    expect(call("ping").ok).toBe(true);
    expect(call("getStatus").ok).toBe(true);
    expect(call("setMode", { mode: "auto" }).ok).toBe(true);
    expect(call("setMode", { mode: "invalid-mode" }).error?.code).toBe("ACTION_FAILED");
    expect(call("setScenario", { scenario: "staging" }).ok).toBe(true);
    expect(call("setScenario", { scenario: "default" }).ok).toBe(true);

    // getRecordings + filters + redaction check
    const listRes = call("getRecordings", {
      protocol: "rest",
      method: "GET",
      status: 200,
      search: "users"
    });
    expect(listRes.ok).toBe(true);
    const recordings = (listRes.data as { recordings: Array<{ key: string; entry: FixtureEntry }> })
      .recordings;
    expect(recordings.length).toBe(1);
    expect(recordings[0].entry.request.headers.authorization).toBe("[REDACTED]");
    const key = recordings[0].key;

    expect(call("getRecording", { key }).ok).toBe(true);
    expect(call("getRecording", { key: "missing" }).error?.code).toBe("NOT_FOUND");

    // Live overrides + compareResponses + saveOverridePermanently + restore
    expect(call("updateResponseOverride", { key: "missing", status: 200 }).error?.code).toBe(
      "NOT_FOUND"
    );
    expect(call("updateResponseOverride", { key, status: 999 }).error?.code).toBe("INVALID_STATUS");
    expect(
      call("updateResponseOverride", {
        key,
        status: 201,
        statusText: "Created",
        headers: { "x-edited": "yes" },
        body: { id: 1, name: "Grace" },
        contentType: "application/json"
      }).ok
    ).toBe(true);

    // Check compareResponses by key and explicitly
    const cmpKey = call("compareResponses", { key });
    expect(cmpKey.ok).toBe(true);
    expect((cmpKey.data as { diff: { equal: boolean } }).diff.equal).toBe(false);
    expect(call("compareResponses", { key: "missing" }).error?.code).toBe("NOT_FOUND");
    expect(call("compareResponses", {}).error?.code).toBe("INVALID_COMPARE");

    // compareRequests
    expect(
      call("compareRequests", {
        original: { method: "GET", url: "/a", headers: {}, body: null },
        actual: { method: "POST", url: "/a", headers: {}, body: { x: 1 } }
      }).ok
    ).toBe(true);
    expect(call("compareRequests", {}).error?.code).toBe("INVALID_COMPARE");

    // saveOverridePermanently validation + execution
    expect(call("saveOverridePermanently", { key }).error?.code).toBe("CONFIRMATION_REQUIRED");
    expect(call("saveOverridePermanently", { key: "missing", confirm: true }).error?.code).toBe(
      "NOT_FOUND"
    );
    expect(call("saveOverridePermanently", { key, confirm: true }).ok).toBe(true);
    expect(savedToStore.length).toBe(1);
    expect(call("saveOverridePermanently", { key, confirm: true }).error?.code).toBe("NO_OVERRIDE");

    // Restore single and all overrides
    call("updateResponseOverride", { key, status: 202 });
    expect(call("restoreResponseOverride", { key }).ok).toBe(true);
    expect(call("restoreAllOverrides").ok).toBe(true);

    // Export & import recordings (schema + array + invalid)
    const exp = call("exportRecordings");
    expect(exp.ok).toBe(true);
    expect(call("importRecordings", { data: exp.data, persist: true }).ok).toBe(true);
    expect(savedRtToStore.length).toBe(1);
    expect(
      call("importRecordings", { data: [makeEntry("/api/extra", { ok: true })], persist: true }).ok
    ).toBe(true);
    expect(call("importRecordings", { data: "bad" }).error?.code).toBe("INVALID_IMPORT");

    // Delete recording (confirmation required, not found, confirmed)
    expect(call("deleteRecording", { key }).error?.code).toBe("CONFIRMATION_REQUIRED");
    expect(call("deleteRecording", { key: "missing", confirm: true }).error?.code).toBe(
      "NOT_FOUND"
    );
    expect(call("deleteRecording", { key, confirm: true, persist: true }).ok).toBe(true);
    expect(removedFromStore.length).toBe(1);

    // Chaos actions
    expect(call("getChaosState").ok).toBe(true);
    expect(call("setChaosEnabled", { enabled: true }).ok).toBe(true);
    expect(call("setChaosEnabled", { enabled: false }).ok).toBe(true);
    expect(call("setChaosSeed", { seed: "dt-seed" }).ok).toBe(true);
    expect(call("setChaosSeed", { seed: {} }).ok).toBe(true);

    const addedSc = call("upsertChaosScenario", {
      scenario: { name: "dt-503", type: "http-error", httpError: { status: 503 } }
    });
    expect(addedSc.ok).toBe(true);
    const scId = (addedSc.data as { scenario: { id: string } }).scenario.id;
    expect(
      call("upsertChaosScenario", {
        scenario: {
          id: scId,
          name: "dt-503-updated",
          type: "http-error",
          httpError: { status: 502 }
        }
      }).ok
    ).toBe(true);
    expect(call("toggleChaosScenario", { id: scId, enabled: false }).ok).toBe(true);
    expect(call("toggleChaosScenario", { id: scId, enabled: true }).ok).toBe(true);
    expect(call("toggleChaosScenario", { id: "missing", enabled: true }).error?.code).toBe(
      "NOT_FOUND"
    );
    expect(call("deleteChaosScenario", { id: scId }).ok).toBe(true);
    expect(call("resetChaos").ok).toBe(true);

    // Network profile actions
    expect(call("getNetworkProfile").ok).toBe(true);
    expect(call("setNetworkProfile", { profile: "slow-3g" }).ok).toBe(true);
    expect(engine.isChaosEnabled()).toBe(true);
    expect(call("setNetworkProfile", { profile: "online", enableChaos: false }).ok).toBe(true);

    // Activity actions
    expect(call("getActivity", { filter: { limit: 10 } }).ok).toBe(true);
    expect(call("clearActivity").ok).toBe(true);

    // Persistent save disabled controller
    const roController = createDevToolsController(engine, { allowPersistentSaves: false });
    expect(
      roController.handleMessage(makeReq("saveOverridePermanently", { key: "k", confirm: true }))
        .error?.code
    ).toBe("PERSISTENCE_DISABLED");
    roController.destroy();

    expect(events.length).toBeGreaterThan(0);
    unsub();
    controller.destroy();
  });

  it("installs origin-validated browser postMessage DevTools bridge cleanly via installHarness", async () => {
    const win = new Window({ url: "http://localhost:5173/" });
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const posted: Array<{ msg: unknown; origin: string }> = [];

    const origAdd = globalThis.addEventListener;
    const origRemove = globalThis.removeEventListener;
    const origPost = (globalThis as unknown as { postMessage?: unknown }).postMessage;
    const origLocation = (globalThis as unknown as { location?: unknown }).location;
    const origDocument = (globalThis as unknown as { document?: unknown }).document;

    (globalThis as unknown as Record<string, unknown>).location = {
      origin: "http://localhost:5173",
      href: "http://localhost:5173/app"
    };
    (globalThis as unknown as Record<string, unknown>).document = { title: "Demo React App" };
    (globalThis as unknown as Record<string, unknown>).addEventListener = (
      type: string,
      fn: (ev: unknown) => void
    ) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    };
    (globalThis as unknown as Record<string, unknown>).removeEventListener = (
      type: string,
      fn: (ev: unknown) => void
    ) => {
      listeners.get(type)?.delete(fn);
    };
    (globalThis as unknown as Record<string, unknown>).postMessage = (
      msg: unknown,
      origin: string
    ) => {
      posted.push({ msg, origin });
    };

    cleanups.push(() => {
      globalThis.addEventListener = origAdd;
      globalThis.removeEventListener = origRemove;
      (globalThis as unknown as Record<string, unknown>).postMessage = origPost;
      (globalThis as unknown as Record<string, unknown>).location = origLocation;
      (globalThis as unknown as Record<string, unknown>).document = origDocument;
      void win.happyDOM.close();
    });

    const controller = installHarness({
      mode: "replay",
      fixtures: [makeEntry("/api/bridge")],
      interceptFetch: false,
      interceptXHR: false,
      interceptWebSocket: false,
      interceptSSE: false,
      devtools: { enabled: true }
    });
    cleanups.push(() => controller.uninstall());

    expect(controller.devtoolsBridge?.active).toBe(true);
    expect(controller.devtoolsBridge?.getStatus().appInfo.name).toBe("Demo React App");
    // Ready announcement emitted
    expect(posted.length).toBe(1);

    const dispatch = (event: Record<string, unknown>) => {
      for (const fn of listeners.get("message") ?? []) fn(event);
    };

    // Reject foreign source and cross-origin
    dispatch({ source: {}, origin: "http://localhost:5173", data: makeReq("ping") });
    dispatch({ source: globalThis, origin: "https://evil.example", data: makeReq("ping") });
    // Ignore non-devtools and non-request messages
    dispatch({ source: globalThis, origin: "http://localhost:5173", data: { foo: "bar" } });
    dispatch({
      source: globalThis,
      origin: "http://localhost:5173",
      data: { channel: DEVTOOLS_CHANNEL, type: "response", id: "1" }
    });
    expect(posted.length).toBe(1);

    // Valid same-origin request succeeds
    dispatch({ source: globalThis, origin: "http://localhost:5173", data: makeReq("getStatus") });
    expect(posted.length).toBe(2);
    expect((posted[1].msg as { ok: boolean }).ok).toBe(true);
    expect(posted[1].origin).toBe("http://localhost:5173");

    // Live activity event pushed via postMessage
    controller.engine.activity.record({
      kind: "replay",
      protocol: "rest",
      url: "/api/bridge",
      status: 200
    });
    expect(posted.length).toBe(3);

    // Explicit allowedOrigins wildcard + null origin + postMessage error resilience
    const bridge2 = installDevToolsBridge(controller, { allowedOrigins: ["*"] });
    dispatch({ source: globalThis, origin: "https://any.origin", data: makeReq("ping") });
    bridge2.uninstall();
    bridge2.uninstall(); // idempotent

    // Explicit allowedOrigins list & throwing postMessage
    (globalThis as unknown as Record<string, unknown>).postMessage = () => {
      throw new Error("window closing");
    };
    (globalThis as unknown as Record<string, unknown>).location = {
      origin: "null",
      href: "file:///a"
    };
    const bridge3 = installDevToolsBridge(controller.engine, {
      allowedOrigins: ["http://localhost:5173"]
    });
    dispatch({ source: globalThis, origin: "http://localhost:5173", data: makeReq("ping") });
    bridge3.uninstall();

    const bridge4 = installDevToolsBridge(controller.engine);
    dispatch({ source: globalThis, origin: "null", data: makeReq("ping") });
    bridge4.uninstall();

    controller.uninstall();
    expect(controller.devtoolsBridge?.active).toBe(false);
    // Events after uninstall are ignored
    dispatch({ source: globalThis, origin: "http://localhost:5173", data: makeReq("ping") });

    // Edge cases for config, engine bucket operations, diff defaults, overrides, activity, protocol & bridge
    expect(normalizeDevToolsConfig({ devtools: {} }).enabled).toBe(false);

    const eng = new MockReplayEngine({
      mode: "replay",
      fixtures: [makeEntry("/api/a"), makeEntry("/api/b")]
    });
    // Two fixtures sharing signature in one bucket -> remove one keeps bucket
    eng.loadFixtures([
      { ...makeEntry("/api/a"), scenario: "s1" },
      { ...makeEntry("/api/a"), scenario: "s2" }
    ]);
    const s1Entry = eng.getFixtures({ scenario: "s1" })[0];
    expect(eng.removeFixtureByKey(getFixtureIdentityKey(s1Entry))).toBe(true);
    const bEntry = eng.getFixtures().find((e) => e.request.url === "/api/b")!;
    expect(eng.removeFixtureByKey(getFixtureIdentityKey(bEntry))).toBe(true);
    expect(eng.removeFixtureByKey("does-not-exist")).toBe(false);
    expect(eng.replaceFixtureByKey("does-not-exist", s1Entry)).toBe(false);

    // Diff defaults (omitted method, body, statusText)
    expect(compareRequests({ url: "/x" }, { url: "/x" }).equal).toBe(true);
    expect(
      compareResponses(
        { status: 200, headers: {}, body: undefined },
        { status: 200, headers: {}, body: undefined }
      ).equal
    ).toBe(true);

    // LiveOverrideStore incremental merges preserving existing fields + entry without contentType/statusText
    const os = new LiveOverrideStore();
    const bareEntry: FixtureEntry = {
      signature: "GET::/bare::null",
      recordedAt: "2026-01-01T00:00:00.000Z",
      request: { method: "GET", url: "/bare", headers: {}, body: null },
      response: { status: 200, headers: {}, body: { ok: true } }
    };
    const bareKey = getFixtureIdentityKey(bareEntry);
    os.setOverride(bareKey, bareEntry.signature, {
      status: 201,
      statusText: "Created",
      headers: { "x-1": "a" },
      body: { v: 1 },
      contentType: "application/json"
    });
    // Empty second patch preserves all previously set override fields
    const preserved = os.setOverride(bareKey, bareEntry.signature, {});
    expect(preserved.status).toBe(201);
    expect(preserved.statusText).toBe("Created");
    expect(preserved.headers).toEqual({ "x-1": "a" });
    expect(preserved.body).toEqual({ v: 1 });
    expect(preserved.contentType).toBe("application/json");
    // Partial override without statusText/contentType on bare entry
    const bareKey2 = "bare2";
    os.setOverride(bareKey2, bareEntry.signature, { status: 204 });
    const bareEntry2: FixtureEntry = { ...bareEntry, signature: "GET::/bare2::null" };
    os.setOverride(getFixtureIdentityKey(bareEntry2), bareEntry2.signature, {
      headers: { "x-a": "1" }
    });
    expect(os.applyOverride(bareEntry2).entry.response.status).toBe(200);

    // ActivityMonitor status>=400 without error & signature search
    const am = new ActivityMonitor();
    am.record({ kind: "replay", protocol: "rest", url: "/u", status: 404, signature: "SIG_XYZ" });
    expect(am.getEvents({ errorsOnly: true }).length).toBe(1);
    expect(am.getEvents({ search: "sig_xyz" }).length).toBe(1);

    // Protocol edge cases: default options, search by method/signature, import without realtime/persist,
    // export without realtime, updateResponseOverride without status, explicit compareResponses, non-Error throw
    const eng2 = new MockReplayEngine({ mode: "replay", fixtures: [bareEntry] });
    const dt2 = createDevToolsController(eng2);
    expect(dt2.handleMessage(makeReq("getRecordings", { search: "GET" })).ok).toBe(true);
    expect(dt2.handleMessage(makeReq("getRecordings", { search: "/bare" })).ok).toBe(true);
    expect(dt2.handleMessage(makeReq("exportRecordings")).ok).toBe(true);
    expect(
      dt2.handleMessage(
        makeReq("importRecordings", { data: { schemaVersion: 1, fixtures: [bareEntry] } })
      ).ok
    ).toBe(true);
    expect(dt2.handleMessage(makeReq("importRecordings", { data: [bareEntry] })).ok).toBe(true);
    expect(
      dt2.handleMessage(
        makeReq("updateResponseOverride", {
          key: getFixtureIdentityKey(bareEntry),
          body: { ok: 2 }
        })
      ).ok
    ).toBe(true);
    expect(
      dt2.handleMessage(
        makeReq("compareResponses", {
          original: { status: 200, headers: {}, body: { a: 1 } },
          modified: { status: 200, headers: {}, body: { a: 2 } }
        })
      ).ok
    ).toBe(true);
    expect(
      dt2.handleMessage(
        makeReq("deleteRecording", { key: getFixtureIdentityKey(bareEntry), confirm: true })
      ).ok
    ).toBe(true);
    expect(dt2.handleMessage(makeReq("getActivity")).ok).toBe(true);
    // Missing/non-string key/id branches across protocol actions
    expect(dt2.handleMessage(makeReq("getRecording", {})).error?.code).toBe("NOT_FOUND");
    expect(dt2.handleMessage(makeReq("deleteRecording", { confirm: true })).error?.code).toBe(
      "NOT_FOUND"
    );
    expect(dt2.handleMessage(makeReq("updateResponseOverride", {})).error?.code).toBe("NOT_FOUND");
    expect(dt2.handleMessage(makeReq("restoreResponseOverride", {})).ok).toBe(true);
    expect(dt2.handleMessage(makeReq("deleteChaosScenario", {})).ok).toBe(true);
    expect(dt2.handleMessage(makeReq("toggleChaosScenario", {})).error?.code).toBe("NOT_FOUND");
    const dt2Save = createDevToolsController(eng2, { allowPersistentSaves: true });
    expect(
      dt2Save.handleMessage(makeReq("saveOverridePermanently", { confirm: true })).error?.code
    ).toBe("NOT_FOUND");
    dt2Save.destroy();

    // Browser runtime detection branch in createDevToolsController when window is defined
    const prevWin = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window?: unknown }).window = {};
    const dtWin = createDevToolsController(eng2);
    expect(dtWin.getStatus().appInfo.runtime).toBe("browser");
    dtWin.destroy();
    (globalThis as unknown as { window?: unknown }).window = prevWin;

    vi.spyOn(eng2, "setMode").mockImplementationOnce(() => {
      throw JSON.parse('"non-error-string"') as Error;
    });
    expect(dt2.handleMessage(makeReq("setMode", { mode: "replay" })).error?.message).toBe(
      "non-error-string"
    );
    dt2.destroy();

    // Bridge edge cases: empty/missing origin, missing document/location/postMessage
    const originBridge = installDevToolsBridge(eng2, {
      appInfo: { name: "Custom", url: "http://custom" }
    });
    expect(originBridge.getStatus().appInfo.name).toBe("Custom");
    originBridge.uninstall();

    (globalThis as unknown as Record<string, unknown>).postMessage = undefined;
    (globalThis as unknown as Record<string, unknown>).location = { origin: "", href: "" };
    (globalThis as unknown as Record<string, unknown>).document = { title: "" };
    const noOriginListeners = new Set<(ev: unknown) => void>();
    (globalThis as unknown as Record<string, unknown>).addEventListener = (
      _t: string,
      fn: (ev: unknown) => void
    ) => noOriginListeners.add(fn);
    (globalThis as unknown as Record<string, unknown>).removeEventListener = (
      _t: string,
      fn: (ev: unknown) => void
    ) => noOriginListeners.delete(fn);
    const silentBridge = installDevToolsBridge(eng2);
    for (const fn of noOriginListeners)
      fn({ source: globalThis, origin: "", data: makeReq("ping") });
    expect(silentBridge.getStatus().appInfo.name).toBe("Mock & Replay Harness App");
    silentBridge.uninstall();

    (globalThis as unknown as Record<string, unknown>).addEventListener = undefined;
    (globalThis as unknown as Record<string, unknown>).removeEventListener = undefined;
    const bareBridge = installDevToolsBridge(eng2);
    bareBridge.uninstall();
  });
});
