import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installHarness } from "../src/browser/index.js";
import { DEVTOOLS_CHANNEL, DEVTOOLS_PROTOCOL_VERSION } from "../src/core/devtools/protocol.js";
import { FixtureStore } from "../src/core/store.js";
import { startDevToolsStudio } from "../src/devtools/index.js";
import type { FixtureEntry } from "../src/core/types.js";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe("Phase 3 Cross-Feature E2E Workflow — App + Chrome Extension Bridge + DevTools Studio + Chaos + Live Editor", () => {
  it("executes the complete 15-step workflow end-to-end without manually editing fixture files", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-phase3-e2e-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const fixturePath = path.join(tmpDir, "session.json");
    const store = new FixtureStore(fixturePath);
    const originalFixture: FixtureEntry = {
      signature: "GET::http://app.local/api/checkout::null",
      recordedAt: "2026-01-01T00:00:00.000Z",
      request: {
        method: "GET",
        url: "http://app.local/api/checkout",
        headers: { authorization: "Bearer secret-prod-token" },
        body: null
      },
      response: {
        status: 200,
        statusText: "OK",
        headers: { "content-type": "application/json" },
        body: { orderId: "ord-100", status: "ready", total: 49.99 },
        contentType: "application/json"
      }
    };
    store.save(originalFixture);
    const diskSnapshotBefore = fs.readFileSync(fixturePath, "utf-8");

    // Set up browser postMessage bus to simulate Chrome Extension detection on the running app
    const postedMessages: unknown[] = [];
    const messageListeners = new Set<(ev: unknown) => void>();
    const origFetch = globalThis.fetch;
    const origAdd = globalThis.addEventListener;
    const origRemove = globalThis.removeEventListener;
    const origPost = (globalThis as unknown as { postMessage?: unknown }).postMessage;
    const origLoc = (globalThis as unknown as { location?: unknown }).location;
    const origDoc = (globalThis as unknown as { document?: unknown }).document;

    (globalThis as unknown as Record<string, unknown>).location = {
      origin: "http://localhost:5173",
      href: "http://localhost:5173/checkout"
    };
    (globalThis as unknown as Record<string, unknown>).document = { title: "Checkout SPA" };
    (globalThis as unknown as Record<string, unknown>).addEventListener = (
      type: string,
      fn: (ev: unknown) => void
    ) => {
      if (type === "message") messageListeners.add(fn);
    };
    (globalThis as unknown as Record<string, unknown>).removeEventListener = (
      type: string,
      fn: (ev: unknown) => void
    ) => {
      if (type === "message") messageListeners.delete(fn);
    };
    (globalThis as unknown as Record<string, unknown>).postMessage = (msg: unknown) => {
      postedMessages.push(msg);
    };

    cleanups.push(() => {
      globalThis.fetch = origFetch;
      globalThis.addEventListener = origAdd;
      globalThis.removeEventListener = origRemove;
      (globalThis as unknown as Record<string, unknown>).postMessage = origPost;
      (globalThis as unknown as Record<string, unknown>).location = origLoc;
      (globalThis as unknown as Record<string, unknown>).document = origDoc;
    });

    // Step 1: Start application using mock-replay-harness with DevTools bridge enabled
    const harness = installHarness({
      mode: "replay",
      fixtures: store.entries,
      include: ["http://app.local/api"],
      interceptXHR: false,
      interceptWebSocket: false,
      interceptSSE: false,
      devtools: { enabled: true }
    });
    cleanups.push(() => harness.uninstall());

    // Step 2 & 3: Chrome Extension content script pings and detects the running harness
    for (const fn of messageListeners) {
      fn({
        source: globalThis,
        origin: "http://localhost:5173",
        data: {
          channel: DEVTOOLS_CHANNEL,
          protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
          type: "request",
          id: "ext-detect-1",
          action: "ping"
        }
      });
    }
    const pingReply = postedMessages.find((m) => (m as { id?: string }).id === "ext-detect-1") as {
      ok: boolean;
      data: { pong: boolean; appInfo: { name: string } };
    };
    expect(pingReply.ok).toBe(true);
    expect(pingReply.data.pong).toBe(true);
    expect(pingReply.data.appInfo.name).toBe("Checkout SPA");

    // Step 4: Launch Standalone DevTools Studio connected to the running harness engine
    const studio = await startDevToolsStudio({
      engine: harness.engine,
      store,
      port: 0,
      allowPersistentSaves: false
    });
    cleanups.push(() => studio.close());

    const studioRpc = async <T = Record<string, unknown>>(
      action: string,
      payload: Record<string, unknown> = {}
    ): Promise<T> => {
      const res = await origFetch(`${studio.url}/api/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-mrh-token": studio.authToken!
        },
        body: JSON.stringify({
          channel: DEVTOOLS_CHANNEL,
          protocolVersion: DEVTOOLS_PROTOCOL_VERSION,
          type: "request",
          id: `e2e-${action}-${Date.now()}`,
          action,
          payload
        })
      });
      const json = (await res.json()) as { ok: boolean; data: T; error?: { message: string } };
      expect(json.ok).toBe(true);
      return json.data;
    };

    // Step 5: Browse existing recordings in DevTools Studio
    const recList = await studioRpc<{
      recordings: Array<{ key: string; url: string; entry: FixtureEntry }>;
    }>("getRecordings", { search: "checkout" });
    expect(recList.recordings.length).toBe(1);
    const key = recList.recordings[0].key;
    // Sensitive auth token is redacted in DevTools
    expect(recList.recordings[0].entry.request.headers.authorization).toBe("[REDACTED]");

    // Step 6: Inspect API request details
    const inspected = await studioRpc<{
      key: string;
      method: string;
      status: number;
      entry: FixtureEntry;
    }>("getRecording", { key });
    expect(inspected.method).toBe("GET");
    expect(inspected.status).toBe(200);

    // Step 7: Modify mocked response live (non-destructive override) & execute request
    await studioRpc("updateResponseOverride", {
      key,
      status: 202,
      headers: { "content-type": "application/json", "x-promo": "vip" },
      body: { orderId: "ord-100", status: "priority-queued", total: 39.99, discount: 10 }
    });

    const editedRes = await fetch("http://app.local/api/checkout");
    expect(editedRes.status).toBe(202);
    expect(editedRes.headers.get("x-mock-replay-override")).toBe("true");
    expect(await editedRes.json()).toEqual({
      orderId: "ord-100",
      status: "priority-queued",
      total: 39.99,
      discount: 10
    });

    // Step 8, 9, 10: Create chaos scenario for that endpoint, configure Slow 3G, and activate
    const createdScenario = await studioRpc<{ scenario: { id: string; name: string } }>(
      "upsertChaosScenario",
      {
        scenario: {
          name: "checkout-503-outage",
          description: "Simulate payment gateway 503 during checkout",
          url: "/api/checkout",
          methods: ["GET"],
          type: "http-error",
          probability: 1,
          priority: 10,
          httpError: {
            status: 503,
            headers: { "retry-after": "30" },
            body: { error: "Checkout gateway unavailable" }
          }
        }
      }
    );
    expect(createdScenario.scenario.name).toBe("checkout-503-outage");

    // Configure slow-3g (verify slow-3g profile is set, then use short custom delay for fast CI test)
    const slow3gRes = await studioRpc<{ active: { name: string; requestLatencyMs: number } }>(
      "setNetworkProfile",
      { profile: "slow-3g" }
    );
    expect(slow3gRes.active.name).toBe("slow-3g");
    expect(slow3gRes.active.requestLatencyMs).toBeGreaterThanOrEqual(400);

    // Override with fast latency profile right after asserting Slow 3G so test finishes quickly
    await studioRpc("setNetworkProfile", {
      profile: { name: "slow-3g-fast-ci", requestLatencyMs: 15, responseLatencyMs: 15 }
    });
    await studioRpc("toggleChaosScenario", { id: createdScenario.scenario.id, enabled: true });
    await studioRpc("setChaosEnabled", { enabled: true });

    // Step 11 & 12: Execute application request and observe injected 503 failure & latency
    const t0 = Date.now();
    const chaosRes = await fetch("http://app.local/api/checkout");
    const elapsedMs = Date.now() - t0;
    expect(chaosRes.status).toBe(503);
    expect(chaosRes.headers.get("retry-after")).toBe("30");
    expect(await chaosRes.json()).toEqual({ error: "Checkout gateway unavailable" });
    expect(elapsedMs).toBeGreaterThanOrEqual(10);

    // Step 13: Compare original and modified responses in Request Comparator
    const comparison = await studioRpc<{
      diff: {
        equal: boolean;
        summary: { added: number; changed: number };
        entries: Array<{ path: string }>;
      };
    }>("compareResponses", { key });
    expect(comparison.diff.equal).toBe(false);
    expect(comparison.diff.summary.added).toBeGreaterThanOrEqual(2); // x-promo header + discount field
    expect(comparison.diff.summary.changed).toBeGreaterThanOrEqual(2); // status + total + status field

    // Step 14: Inspect activity logs showing replay, override, and chaos injection events
    const activity = await studioRpc<{
      events: Array<{ kind: string; url: string; chaosScenario?: string; status?: number }>;
    }>("getActivity", {});
    expect(activity.events.some((e) => e.kind === "override")).toBe(true);
    expect(activity.events.some((e) => e.kind === "replay" && e.status === 202)).toBe(true);
    expect(
      activity.events.some(
        (e) => e.kind === "chaos" && e.chaosScenario === "checkout-503-outage" && e.status === 503
      )
    ).toBe(true);

    // Step 15: Verify original fixture file on disk was NEVER mutated without explicit user save!
    const diskSnapshotAfter = fs.readFileSync(fixturePath, "utf-8");
    expect(diskSnapshotAfter).toBe(diskSnapshotBefore);

    // Restore original and disable chaos -> application recovers cleanly to original 200 fixture
    await studioRpc("restoreResponseOverride", { key });
    await studioRpc("setChaosEnabled", { enabled: false });
    const recoveredRes = await fetch("http://app.local/api/checkout");
    expect(recoveredRes.status).toBe(200);
    expect(await recoveredRes.json()).toEqual({
      orderId: "ord-100",
      status: "ready",
      total: 49.99
    });
  });
});
