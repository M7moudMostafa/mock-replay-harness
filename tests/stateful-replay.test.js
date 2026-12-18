import { afterEach, describe, expect, it, vi } from "vitest";
import { installFetchHarness, installHarness } from "../src/browser/index.js";
import { MockReplayEngine, MockReplayMissError } from "../src/core/index.js";

const originalGlobalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalGlobalFetch;
  vi.restoreAllMocks();
});

describe("Stateful Replay Engine (v2.0.0)", () => {
  it("reproduces a full auth + CRUD workflow deterministically (login -> me -> create -> read -> update -> read -> delete -> read)", async () => {
    // Simulate a stateful backend in record mode
    const db = new Map();
    let authenticated = false;

    globalThis.fetch = vi.fn(async (input, init = {}) => {
      const url = typeof input === "string" ? input : input.url;
      const method = (init.method || "GET").toUpperCase();
      const body = init.body ? JSON.parse(init.body) : null;

      if (method === "POST" && url.endsWith("/api/auth/login")) {
        authenticated = true;
        return new Response(
          JSON.stringify({ ok: true, user: { id: 1, email: "alice@example.com" }, accessToken: "secret-jwt" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (method === "GET" && url.endsWith("/api/users/me")) {
        if (!authenticated) {
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify({ id: 1, name: "Alice", role: "admin" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (method === "POST" && url.endsWith("/api/users")) {
        const user = { id: 123, name: body.name, role: body.role };
        db.set(123, user);
        return new Response(JSON.stringify(user), {
          status: 201,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (method === "GET" && url.endsWith("/api/users/123")) {
        const user = db.get(123);
        if (!user) {
          return new Response(JSON.stringify({ error: "Not Found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" }
          });
        }
        return new Response(JSON.stringify(user), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (method === "PUT" && url.endsWith("/api/users/123")) {
        const updated = { id: 123, ...body };
        db.set(123, updated);
        return new Response(JSON.stringify(updated), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }

      if (method === "DELETE" && url.endsWith("/api/users/123")) {
        db.delete(123);
        return new Response(null, { status: 204, statusText: "No Content" });
      }

      return new Response(JSON.stringify({ error: "Unexpected" }), { status: 404 });
    });

    const recorded = [];
    const uninstallRecord = installFetchHarness({
      mode: "record",
      onRecord: (entry) => recorded.push(entry)
    });

    async function runWorkflow() {
      const loginRes = await fetch("http://localhost:3000/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "alice@example.com", password: "my-password" })
      });
      const meRes = await fetch("http://localhost:3000/api/users/me");
      const createRes = await fetch("http://localhost:3000/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Bob", role: "editor" })
      });
      const read1Res = await fetch("http://localhost:3000/api/users/123");
      const updateRes = await fetch("http://localhost:3000/api/users/123", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Robert", role: "lead" })
      });
      const read2Res = await fetch("http://localhost:3000/api/users/123");
      const deleteRes = await fetch("http://localhost:3000/api/users/123", {
        method: "DELETE"
      });
      const read3Res = await fetch("http://localhost:3000/api/users/123");

      return {
        loginStatus: loginRes.status,
        me: await meRes.json(),
        created: await createRes.json(),
        readAfterCreate: await read1Res.json(),
        updated: await updateRes.json(),
        readAfterUpdate: await read2Res.json(),
        deleteStatus: deleteRes.status,
        readAfterDeleteStatus: read3Res.status
      };
    }

    const liveResult = await runWorkflow();
    uninstallRecord();

    expect(liveResult.loginStatus).toBe(200);
    expect(liveResult.me).toEqual({ id: 1, name: "Alice", role: "admin" });
    expect(liveResult.created).toEqual({ id: 123, name: "Bob", role: "editor" });
    expect(liveResult.readAfterCreate).toEqual({ id: 123, name: "Bob", role: "editor" });
    expect(liveResult.updated).toEqual({ id: 123, name: "Robert", role: "lead" });
    expect(liveResult.readAfterUpdate).toEqual({ id: 123, name: "Robert", role: "lead" });
    expect(liveResult.deleteStatus).toBe(204);
    expect(liveResult.readAfterDeleteStatus).toBe(404);

    // Now go completely offline and replay twice using session reset!
    const offlineSpy = vi.fn(() => {
      throw new Error("Offline backend must NEVER be called!");
    });
    globalThis.fetch = offlineSpy;

    const harness = installHarness({
      mode: "replay",
      fixtures: recorded,
      interceptXHR: false
    });

    try {
      const replayRun1 = await runWorkflow();
      expect(replayRun1).toEqual(liveResult);
      expect(harness.getSessionHistory()).toHaveLength(8);

      // Reset session and run again -> identical deterministic result
      harness.resetSession();
      expect(harness.getSessionHistory()).toHaveLength(0);

      const replayRun2 = await runWorkflow();
      expect(replayRun2).toEqual(liveResult);
      expect(offlineSpy).toHaveBeenCalledTimes(0);
    } finally {
      harness.uninstall();
    }
  });

  it("isolates independent replay sessions without state leakage", async () => {
    const engine = new MockReplayEngine({ mode: "record" });

    // Record a 2-step sequence for GET /api/cart in default (shared) fixtures
    await engine.record(
      { method: "GET", url: "/api/cart" },
      { status: 200, headers: {}, body: { items: [] } }
    );
    await engine.record(
      { method: "GET", url: "/api/cart" },
      { status: 200, headers: {}, body: { items: ["shoe"] } }
    );

    engine.setMode("replay");

    const sessionA = engine.createSession("session-a");
    const sessionB = engine.createSession("session-b");

    // Advance session A through both steps
    expect(sessionA.findMatch({ method: "GET", url: "/api/cart" }).entry.response.body).toEqual({
      items: []
    });
    expect(sessionA.findMatch({ method: "GET", url: "/api/cart" }).entry.response.body).toEqual({
      items: ["shoe"]
    });

    // Session B starts fresh at step 0 despite Session A being at step 2
    expect(sessionB.findMatch({ method: "GET", url: "/api/cart" }).entry.response.body).toEqual({
      items: []
    });

    // Resetting session A does not affect session B
    sessionA.reset();
    expect(sessionA.findMatch({ method: "GET", url: "/api/cart" }).entry.response.body).toEqual({
      items: []
    });
    expect(sessionB.findMatch({ method: "GET", url: "/api/cart" }).entry.response.body).toEqual({
      items: ["shoe"]
    });

    // Per-session custom state is isolated
    sessionA.setState("user", "Alice");
    sessionB.setState("user", "Bob");
    expect(sessionA.getState("user")).toBe("Alice");
    expect(sessionB.getState("user")).toBe("Bob");
  });

  it("isolates session-specific recorded workflows so private sessions never leak fixtures", async () => {
    const engine = new MockReplayEngine({ mode: "record" });

    await engine.record(
      { method: "GET", url: "/api/me" },
      { status: 200, headers: {}, body: { role: "admin" } },
      10,
      { sessionId: "admin-session" }
    );
    await engine.record(
      { method: "GET", url: "/api/me" },
      { status: 200, headers: {}, body: { role: "guest" } },
      10,
      { sessionId: "guest-session" }
    );

    engine.setMode("replay");

    const adminMatch = engine.findMatch({ method: "GET", url: "/api/me" }, { sessionId: "admin-session" });
    const guestMatch = engine.findMatch({ method: "GET", url: "/api/me" }, { sessionId: "guest-session" });
    const unknownMatch = engine.findMatch({ method: "GET", url: "/api/me" }, { sessionId: "unknown-session" });

    expect(adminMatch.entry?.response.body).toEqual({ role: "admin" });
    expect(guestMatch.entry?.response.body).toEqual({ role: "guest" });
    expect(unknownMatch.entry).toBeNull();
  });

  it("supports header-based session routing in fetch requests", async () => {
    const engine = new MockReplayEngine({
      mode: "record",
      stateful: { sessionHeader: "x-replay-session" }
    });

    await engine.record(
      { method: "GET", url: "http://localhost:3000/api/step" },
      { status: 200, headers: {}, body: { step: 1 } }
    );
    await engine.record(
      { method: "GET", url: "http://localhost:3000/api/step" },
      { status: 200, headers: {}, body: { step: 2 } }
    );

    engine.setMode("replay");
    globalThis.fetch = vi.fn(() => {
      throw new Error("Offline");
    });

    const uninstall = installFetchHarness(engine);
    try {
      const a1 = await (
        await fetch("http://localhost:3000/api/step", { headers: { "X-Replay-Session": "alpha" } })
      ).json();
      const b1 = await (
        await fetch("http://localhost:3000/api/step", { headers: { "X-Replay-Session": "beta" } })
      ).json();
      const a2 = await (
        await fetch("http://localhost:3000/api/step", { headers: { "X-Replay-Session": "alpha" } })
      ).json();

      expect(a1).toEqual({ step: 1 });
      expect(b1).toEqual({ step: 1 });
      expect(a2).toEqual({ step: 2 });
    } finally {
      uninstall();
    }
  });

  it("prevents unrelated requests from consuming each other's fixtures", async () => {
    const engine = new MockReplayEngine({ mode: "record" });

    await engine.record(
      { method: "GET", url: "/api/orders/1" },
      { status: 200, headers: {}, body: { status: "draft" } }
    );
    await engine.record(
      { method: "GET", url: "/api/orders/1" },
      { status: 200, headers: {}, body: { status: "paid" } }
    );
    await engine.record(
      { method: "GET", url: "/api/notifications" },
      { status: 200, headers: {}, body: { unread: 3 } }
    );

    engine.setMode("replay");

    expect(engine.findMatch({ method: "GET", url: "/api/orders/1" }).entry.response.body).toEqual({
      status: "draft"
    });
    // Interleaved unrelated calls must not touch /api/orders/1 cursor
    expect(
      engine.findMatch({ method: "GET", url: "/api/notifications" }).entry.response.body
    ).toEqual({ unread: 3 });
    expect(
      engine.findMatch({ method: "GET", url: "/api/notifications" }).entry.response.body
    ).toEqual({ unread: 3 });

    expect(engine.findMatch({ method: "GET", url: "/api/orders/1" }).entry.response.body).toEqual({
      status: "paid"
    });
  });

  it("handles unexpected and missing requests gracefully with MockReplayMissError and onMiss hook", async () => {
    const misses = [];
    globalThis.fetch = vi.fn(() => {
      throw new Error("Must not call real network");
    });

    const harness = installHarness({
      mode: "replay",
      fixtures: [],
      interceptXHR: false,
      onMiss: (sig, req, meta) => {
        misses.push({ sig, url: req.url, sessionId: meta.sessionId });
      }
    });

    try {
      await expect(fetch("http://localhost:3000/api/unexpected")).rejects.toBeInstanceOf(
        MockReplayMissError
      );
      expect(misses).toHaveLength(1);
      expect(misses[0].url).toBe("http://localhost:3000/api/unexpected");
      expect(misses[0].sessionId).toBe("default");
      expect(harness.getStats().misses).toBe(1);
      expect(harness.getSessionHistory()[0].type).toBe("miss");
    } finally {
      harness.uninstall();
    }
  });
});
