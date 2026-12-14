import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockReplayMissError,
  REDACTED_PLACEHOLDER,
  installFetchHarness
} from "../src/browser/index.js";
import type { FixtureEntry } from "../src/core/types.js";

const originalGlobalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalGlobalFetch;
  vi.restoreAllMocks();
});

describe("Fetch Interceptor", () => {
  it("records real fetch requests and scrubs sensitive fields", async () => {
    const recorded: FixtureEntry[] = [];
    const backendSpy = vi.fn(async () => {
      return new Response(
        JSON.stringify({ id: 42, name: "Widget", apiKey: "secret-key-999" }),
        {
          status: 201,
          statusText: "Created",
          headers: { "Content-Type": "application/json", "X-Backend": "live" }
        }
      );
    });

    globalThis.fetch = backendSpy as unknown as typeof fetch;

    const uninstall = installFetchHarness({
      mode: "record",
      onRecord: (entry) => {
        recorded.push(entry);
      }
    });

    try {
      const res = await fetch("http://localhost:3000/api/items", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer super-secret"
        },
        body: JSON.stringify({ title: "Widget", timestamp: 1700000000 })
      });

      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({ id: 42, name: "Widget", apiKey: "secret-key-999" });
      expect(backendSpy).toHaveBeenCalledTimes(1);

      expect(recorded).toHaveLength(1);
      expect(recorded[0].request.headers.authorization).toBe(REDACTED_PLACEHOLDER);
      expect((recorded[0].response.body as { apiKey: string }).apiKey).toBe(REDACTED_PLACEHOLDER);
    } finally {
      uninstall();
    }
  });

  it("replays recorded responses in replay mode with ZERO real backend requests", async () => {
    const recorded: FixtureEntry[] = [];
    const liveBackendSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ users: ["Alice", "Bob"] }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    globalThis.fetch = liveBackendSpy as unknown as typeof fetch;

    // 1. Record phase
    const uninstallRecord = installFetchHarness({
      mode: "record",
      onRecord: (entry) => {
        recorded.push(entry);
      }
    });

    await fetch("http://localhost:3000/api/users?role=admin&active=true");
    uninstallRecord();
    expect(liveBackendSpy).toHaveBeenCalledTimes(1);

    // 2. Replay phase (backend disconnected / spy reset)
    const offlineBackendSpy = vi.fn(async () => {
      throw new Error("Backend is offline — this must NEVER be called in replay mode!");
    });
    globalThis.fetch = offlineBackendSpy as unknown as typeof fetch;

    const uninstallReplay = installFetchHarness({
      mode: "replay",
      fixtures: recorded
    });

    try {
      // Notice reordered query parameters + extra ignored timestamp param
      const res = await fetch("http://localhost:3000/api/users?active=true&role=admin&_t=999");
      expect(res.status).toBe(200);
      expect(res.headers.get("x-mock-replay-harness")).toBe("hit");
      expect(await res.json()).toEqual({ users: ["Alice", "Bob"] });

      // Critical assertion: zero real network requests made
      expect(offlineBackendSpy).toHaveBeenCalledTimes(0);
    } finally {
      uninstallReplay();
    }
  });

  it("throws MockReplayMissError in replay mode without calling backend on unrecorded requests", async () => {
    const offlineBackendSpy = vi.fn(async () => {
      return new Response("should not happen");
    });
    globalThis.fetch = offlineBackendSpy as unknown as typeof fetch;

    const uninstall = installFetchHarness({
      mode: "replay",
      fixtures: []
    });

    try {
      await expect(fetch("http://localhost:3000/api/unrecorded")).rejects.toBeInstanceOf(
        MockReplayMissError
      );
      expect(offlineBackendSpy).toHaveBeenCalledTimes(0);
    } finally {
      uninstall();
    }
  });

  it("handles 204 No Content and plain text responses cleanly", async () => {
    const recorded: FixtureEntry[] = [];
    const backendSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/delete")) {
        return new Response(null, { status: 204, statusText: "No Content" });
      }
      return new Response("hello plain text", {
        status: 200,
        headers: { "Content-Type": "text/plain" }
      });
    });

    globalThis.fetch = backendSpy as unknown as typeof fetch;

    const uninstallRecord = installFetchHarness({
      mode: "record",
      onRecord: (e) => {
        recorded.push(e);
      }
    });

    await fetch("http://localhost:3000/api/delete", { method: "DELETE" });
    await fetch("http://localhost:3000/api/hello");
    uninstallRecord();

    const offlineSpy = vi.fn();
    globalThis.fetch = offlineSpy as unknown as typeof fetch;

    const uninstallReplay = installFetchHarness({
      mode: "replay",
      fixtures: recorded
    });

    try {
      const delRes = await fetch("http://localhost:3000/api/delete", { method: "DELETE" });
      expect(delRes.status).toBe(204);
      expect(delRes.headers.get("x-mock-replay-harness")).toBe("hit");

      const textRes = await fetch("http://localhost:3000/api/hello");
      expect(textRes.status).toBe(200);
      expect(await textRes.text()).toBe("hello plain text");
      expect(offlineSpy).toHaveBeenCalledTimes(0);
    } finally {
      uninstallReplay();
    }
  });

  it("respects exclude patterns and auto mode", async () => {
    const backendSpy = vi.fn(async () => {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });

    globalThis.fetch = backendSpy as unknown as typeof fetch;

    const uninstall = installFetchHarness({
      mode: "auto",
      exclude: ["/__internal"]
    });

    try {
      // Excluded URL always passes through
      await fetch("http://localhost:3000/__internal/health");
      await fetch("http://localhost:3000/__internal/health");
      expect(backendSpy).toHaveBeenCalledTimes(2);

      // Included URL: first call records (miss), second call replays (hit)
      const first = await fetch("http://localhost:3000/api/data");
      expect(first.headers.get("x-mock-replay-harness")).toBeNull();
      expect(backendSpy).toHaveBeenCalledTimes(3);

      const second = await fetch("http://localhost:3000/api/data");
      expect(second.headers.get("x-mock-replay-harness")).toBe("hit");
      expect(await second.json()).toEqual({ ok: true });
      expect(backendSpy).toHaveBeenCalledTimes(3);
    } finally {
      uninstall();
    }
  });
});
