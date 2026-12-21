import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFetchHarness } from "../src/browser/index.js";
import {
  FixtureStore,
  MockReplayEngine,
  MockReplayMissError,
  MockReplaySequenceExhaustedError,
  type FixtureEntry,
  type ReplaySessionHandle
} from "../src/core/index.js";

const originalGlobalFetch = globalThis.fetch;
const tempDirs: string[] = [];

function createTempFixturePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-seq-test-"));
  tempDirs.push(dir);
  return path.join(dir, "polling-session.json");
}

afterEach(() => {
  globalThis.fetch = originalGlobalFetch;
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Request Sequencing & Polling Support (v2.0.0)", () => {
  it("records, persists to disk, and replays ordered polling responses (pending -> processing -> completed)", async () => {
    const fixtureFile = createTempFixturePath();
    const store = new FixtureStore(fixtureFile);

    const states = ["pending", "processing", "completed"];
    let callIdx = 0;

    globalThis.fetch = vi.fn(async () => {
      const status = states[Math.min(callIdx++, states.length - 1)];
      return new Response(JSON.stringify({ jobId: 123, status }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }) as unknown as typeof globalThis.fetch;

    const uninstallRecord = installFetchHarness({
      mode: "record",
      onRecord: (entry) => store.save(entry)
    });

    try {
      const r1 = await (await fetch("http://localhost:3000/api/jobs/123/status")).json();
      const r2 = await (await fetch("http://localhost:3000/api/jobs/123/status")).json();
      const r3 = await (await fetch("http://localhost:3000/api/jobs/123/status")).json();
      expect([r1.status, r2.status, r3.status]).toEqual(["pending", "processing", "completed"]);
    } finally {
      uninstallRecord();
    }

    const reloadedStore = new FixtureStore(fixtureFile);
    expect(reloadedStore.count()).toBe(3);

    globalThis.fetch = vi.fn(() => {
      throw new Error("Offline backend must never be called");
    }) as unknown as typeof globalThis.fetch;

    const uninstallReplay = installFetchHarness({
      mode: "replay",
      fixtures: reloadedStore.entries
    });

    try {
      const p1 = await (await fetch("http://localhost:3000/api/jobs/123/status")).json();
      const p2 = await (await fetch("http://localhost:3000/api/jobs/123/status")).json();
      const p3 = await (await fetch("http://localhost:3000/api/jobs/123/status")).json();
      const p4 = await (await fetch("http://localhost:3000/api/jobs/123/status")).json();

      expect([p1.status, p2.status, p3.status, p4.status]).toEqual([
        "pending",
        "processing",
        "completed",
        "completed"
      ]);
    } finally {
      uninstallReplay();
    }
  });

  it("supports configurable sequence exhaustion policies: repeat-last, cycle, error, and fallback", async () => {
    const baseFixtures: FixtureEntry[] = [
      {
        signature: "GET::/api/poll::null",
        recordedAt: new Date().toISOString(),
        sequenceIndex: 0,
        request: { method: "GET", url: "/api/poll", headers: {}, body: null },
        response: { status: 200, statusText: "OK", headers: {}, body: { step: 1 } }
      },
      {
        signature: "GET::/api/poll::null",
        recordedAt: new Date().toISOString(),
        sequenceIndex: 1,
        request: { method: "GET", url: "/api/poll", headers: {}, body: null },
        response: { status: 200, statusText: "OK", headers: {}, body: { step: 2 } }
      }
    ];

    const cycleEngine = new MockReplayEngine({
      mode: "replay",
      fixtures: baseFixtures,
      sequencing: { enabled: true, onExhausted: "cycle" }
    });
    expect(
      cycleEngine.findMatch<{ step: number }>({ method: "GET", url: "/api/poll" }).entry!.response
        .body.step
    ).toBe(1);
    expect(
      cycleEngine.findMatch<{ step: number }>({ method: "GET", url: "/api/poll" }).entry!.response
        .body.step
    ).toBe(2);
    expect(
      cycleEngine.findMatch<{ step: number }>({ method: "GET", url: "/api/poll" }).entry!.response
        .body.step
    ).toBe(1);
    expect(
      cycleEngine.findMatch<{ step: number }>({ method: "GET", url: "/api/poll" }).entry!.response
        .body.step
    ).toBe(2);

    globalThis.fetch = vi.fn(() => {
      throw new Error("Offline");
    }) as unknown as typeof globalThis.fetch;
    const uninstallErr = installFetchHarness({
      mode: "replay",
      baseUrl: "http://localhost:3000",
      fixtures: baseFixtures,
      sequencing: { enabled: true, onExhausted: "error" }
    });
    try {
      expect(await (await fetch("http://localhost:3000/api/poll")).json()).toEqual({ step: 1 });
      expect(await (await fetch("http://localhost:3000/api/poll")).json()).toEqual({ step: 2 });
      let caught: unknown;
      try {
        await fetch("http://localhost:3000/api/poll");
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(MockReplaySequenceExhaustedError);
      expect(caught).toBeInstanceOf(MockReplayMissError);
    } finally {
      uninstallErr();
    }

    const fallbackEngine = new MockReplayEngine({
      mode: "replay",
      fixtures: baseFixtures,
      sequencing: {
        enabled: true,
        onExhausted: "fallback",
        fallbackResponse: (_req, ctx) => ({
          status: 200,
          headers: { "x-fallback": "true" },
          body: { step: "done", occurrence: ctx.occurrence }
        })
      }
    });
    expect(fallbackEngine.findMatch({ method: "GET", url: "/api/poll" }).entry!.response.body).toEqual(
      { step: 1 }
    );
    expect(fallbackEngine.findMatch({ method: "GET", url: "/api/poll" }).entry!.response.body).toEqual(
      { step: 2 }
    );
    const fb = fallbackEngine.findMatch({ method: "GET", url: "/api/poll" });
    expect(fb.fallback).toBe(true);
    expect(fb.exhausted).toBe(true);
    expect(fb.entry!.response.body).toEqual({ step: "done", occurrence: 3 });
  });

  it("resets individual or all sequence counters deterministically", async () => {
    const engine = new MockReplayEngine({ mode: "record" });

    await engine.record({ method: "GET", url: "/api/a" }, { status: 200, headers: {}, body: { n: 1 } });
    await engine.record({ method: "GET", url: "/api/a" }, { status: 200, headers: {}, body: { n: 2 } });
    await engine.record(
      { method: "GET", url: "/api/b" },
      { status: 200, headers: {}, body: { n: 10 } }
    );
    await engine.record(
      { method: "GET", url: "/api/b" },
      { status: 200, headers: {}, body: { n: 20 } }
    );

    engine.setMode("replay");

    const sigA = engine.computeSignature({ method: "GET", url: "/api/a" });

    expect(
      engine.findMatch<{ n: number }>({ method: "GET", url: "/api/a" }).entry!.response.body.n
    ).toBe(1);
    expect(
      engine.findMatch<{ n: number }>({ method: "GET", url: "/api/b" }).entry!.response.body.n
    ).toBe(10);

    engine.resetSequence(sigA);

    expect(
      engine.findMatch<{ n: number }>({ method: "GET", url: "/api/a" }).entry!.response.body.n
    ).toBe(1);
    expect(
      engine.findMatch<{ n: number }>({ method: "GET", url: "/api/b" }).entry!.response.body.n
    ).toBe(20);

    engine.resetSequence();
    expect(
      engine.findMatch<{ n: number }>({ method: "GET", url: "/api/a" }).entry!.response.body.n
    ).toBe(1);
    expect(
      engine.findMatch<{ n: number }>({ method: "GET", url: "/api/b" }).entry!.response.body.n
    ).toBe(10);
  });

  it("handles concurrent independent polling sessions cleanly", async () => {
    const engine = new MockReplayEngine({ mode: "record" });

    for (const status of ["queued", "running", "finished"]) {
      await engine.record(
        { method: "GET", url: "/api/sync" },
        { status: 200, headers: {}, body: { status } }
      );
    }

    engine.setMode("replay");

    const s1 = engine.createSession("worker-1");
    const s2 = engine.createSession("worker-2");

    async function pollUntilFinished(session: ReplaySessionHandle): Promise<string[]> {
      const seen: string[] = [];
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, i * 2));
        const res = session.findMatch<{ status: string }>({ method: "GET", url: "/api/sync" });
        seen.push(res.entry!.response.body.status);
      }
      return seen;
    }

    const [res1, res2] = await Promise.all([pollUntilFinished(s1), pollUntilFinished(s2)]);
    expect(res1).toEqual(["queued", "running", "finished"]);
    expect(res2).toEqual(["queued", "running", "finished"]);
  });

  it("supports disabling sequencing for v1-style single-entry overwrite behavior", async () => {
    const engine = new MockReplayEngine({
      mode: "record",
      sequencing: { enabled: false }
    });

    await engine.record(
      { method: "GET", url: "/api/config" },
      { status: 200, headers: {}, body: { v: 1 } }
    );
    await engine.record(
      { method: "GET", url: "/api/config" },
      { status: 200, headers: {}, body: { v: 2 } }
    );

    expect(engine.getFixtures()).toHaveLength(1);
    engine.setMode("replay");
    expect(engine.findMatch({ method: "GET", url: "/api/config" }).entry!.response.body).toEqual({
      v: 2
    });
  });
});
