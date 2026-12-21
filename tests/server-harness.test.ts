import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FixtureStore } from "../src/core/index.js";
import { installServerHarness } from "../src/server/index.js";

const originalGlobalFetch = globalThis.fetch;
const tempDirs: string[] = [];

function createTempFixtureFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-server-test-"));
  tempDirs.push(dir);
  return path.join(dir, "server-session.json");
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

describe("Node Server Harness (Next.js App Router / SSR)", () => {
  it("records server-side fetch to FixtureStore and replays offline across scenarios", async () => {
    const fixtureFile = createTempFixtureFile();

    const liveSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ users: [{ id: 1, name: "Server Ada" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    globalThis.fetch = liveSpy as unknown as typeof globalThis.fetch;

    const recordHarness = installServerHarness({
      mode: "record",
      fixtureFile,
      include: ["https://api.example.com"]
    });

    const liveRes = await fetch("https://api.example.com/users");
    expect(liveRes.status).toBe(200);
    expect(await liveRes.json()).toEqual({ users: [{ id: 1, name: "Server Ada" }] });
    recordHarness.uninstall();
    expect(liveSpy).toHaveBeenCalledTimes(1);

    const store = new FixtureStore(fixtureFile);
    expect(store.count()).toBe(1);
    store.save({
      signature: "GET::https://api.example.com/users::null",
      recordedAt: new Date().toISOString(),
      scenario: "empty",
      sequenceIndex: 0,
      request: { method: "GET", url: "https://api.example.com/users", headers: {}, body: null },
      response: { status: 200, statusText: "OK", headers: {}, body: { users: [] } }
    });

    const offlineSpy = vi.fn(() => {
      throw new Error("Server offline — must never hit real network!");
    });
    globalThis.fetch = offlineSpy as unknown as typeof globalThis.fetch;

    const replayHarness = installServerHarness({
      mode: "replay",
      fixtureFile,
      include: ["https://api.example.com"]
    });

    try {
      const defaultRes = await fetch("https://api.example.com/users");
      expect(defaultRes.headers.get("x-mock-replay-harness")).toBe("hit");
      expect(await defaultRes.json()).toEqual({ users: [{ id: 1, name: "Server Ada" }] });

      replayHarness.setScenario("empty");
      const emptyRes = await fetch("https://api.example.com/users");
      expect(await emptyRes.json()).toEqual({ users: [] });

      expect(offlineSpy).toHaveBeenCalledTimes(0);
    } finally {
      replayHarness.uninstall();
    }
  });
});
