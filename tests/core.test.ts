import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FixtureStore,
  MockReplayEngine,
  REDACTED_PLACEHOLDER,
  buildRequestSignature,
  normalizeHeaders,
  normalizeUrl,
  scrubObject,
  shouldInterceptUrl
} from "../src/core/index.js";

const tempDirs: string[] = [];

function createTempFixturePath(filename = "session.json"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-core-test-"));
  tempDirs.push(dir);
  return path.join(dir, "nested", filename);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Deterministic Request Matching", () => {
  it("normalizes query parameter order and strips ignored query params", () => {
    const a = normalizeUrl("/api/items?b=2&a=1&_t=12345", {
      ignoreQueryParams: ["_t"]
    });
    const b = normalizeUrl("/api/items?a=1&b=2&_t=99999", {
      ignoreQueryParams: ["_t"]
    });

    expect(a).toBe("/api/items?a=1&b=2");
    expect(a).toBe(b);
  });

  it("produces identical signatures regardless of JSON key order or ignored fields", () => {
    const sig1 = buildRequestSignature(
      {
        method: "post",
        url: "/api/orders?sort=desc&page=1",
        body: { z: 1, a: { nestedB: 2, nestedA: 1, timestamp: 111 }, _t: 555 }
      },
      { ignoreFields: ["timestamp", "_t"] }
    );

    const sig2 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/orders?page=1&sort=desc",
        body: JSON.stringify({ a: { nestedA: 1, nestedB: 2, timestamp: 999 }, z: 1, _t: 777 })
      },
      { ignoreFields: ["timestamp", "_t"] }
    );

    expect(sig1).toBe(sig2);
  });

  it("supports optional header matching", () => {
    const sigEn = buildRequestSignature(
      {
        method: "GET",
        url: "/api/messages",
        headers: { "Accept-Language": "en-US", "X-Ignore": "foo" }
      },
      { matchHeaders: ["accept-language"] }
    );
    const sigFr = buildRequestSignature(
      {
        method: "GET",
        url: "/api/messages",
        headers: { "Accept-Language": "fr-FR", "X-Ignore": "bar" }
      },
      { matchHeaders: ["accept-language"] }
    );

    expect(sigEn).not.toBe(sigFr);
    expect(sigEn).toContain("en-US");
  });

  it("preserves origin for cross-origin URLs while normalizing same-origin URLs", () => {
    const sameOrigin = normalizeUrl("http://localhost:5173/api/users", {
      baseUrl: "http://localhost:5173"
    });
    const crossOrigin = normalizeUrl("https://api.example.com/v1/users?b=2&a=1", {
      baseUrl: "http://localhost:5173"
    });

    expect(sameOrigin).toBe("/api/users");
    expect(crossOrigin).toBe("https://api.example.com/v1/users?a=1&b=2");
  });

  it("evaluates include and exclude URL filters accurately", () => {
    expect(shouldInterceptUrl("/api/users", ["/api"], ["/__mock_replay"])).toBe(true);
    expect(shouldInterceptUrl("/__mock_replay/record", ["/api"], ["/__mock_replay"])).toBe(false);
    expect(shouldInterceptUrl("/assets/logo.png", ["/api"], ["/__mock_replay"])).toBe(false);
    expect(shouldInterceptUrl("http://localhost:5173/api/v2/items", [/^\/api\//], [])).toBe(true);
  });
});

describe("Sensitive Data Scrubber", () => {
  it("redacts sensitive keys case-insensitively in nested objects and arrays", () => {
    const input = {
      Authorization: "Bearer secret-token",
      user: {
        name: "Alice",
        password: "super-secret-password",
        tokens: [{ apiKey: "k-123", label: "default" }]
      }
    };

    const scrubbed = scrubObject(input);
    expect(scrubbed.Authorization).toBe(REDACTED_PLACEHOLDER);
    expect(scrubbed.user.name).toBe("Alice");
    expect(scrubbed.user.password).toBe(REDACTED_PLACEHOLDER);
    expect(scrubbed.user.tokens[0].apiKey).toBe(REDACTED_PLACEHOLDER);
    expect(scrubbed.user.tokens[0].label).toBe("default");
  });

  it("handles circular references without crashing", () => {
    const obj: Record<string, unknown> = { name: "loop" };
    obj.self = obj;
    const scrubbed = scrubObject(obj);
    expect(scrubbed.name).toBe("loop");
    expect(scrubbed.self).toBe("[Circular]");
  });

  it("normalizes Headers instances, tuples, and plain objects", () => {
    const fromHeaders = normalizeHeaders(new Headers({ "Content-Type": "application/json" }));
    const fromTuples = normalizeHeaders([["X-Custom", "abc"]]);
    const fromObj = normalizeHeaders({ Authorization: "Bearer xyz" });

    expect(fromHeaders).toEqual({ "content-type": "application/json" });
    expect(fromTuples).toEqual({ "x-custom": "abc" });
    expect(fromObj).toEqual({ authorization: "Bearer xyz" });
  });
});

describe("FixtureStore Persistence", () => {
  it("persists, reloads, upserts, removes, and clears fixtures on disk", () => {
    const filePath = createTempFixturePath();
    const store = new FixtureStore(filePath);
    expect(store.count()).toBe(0);

    const entry1 = {
      signature: "GET::/api/users::null",
      recordedAt: new Date().toISOString(),
      request: { method: "GET", url: "/api/users", headers: {}, body: null },
      response: { status: 200, statusText: "OK", headers: {}, body: [{ id: 1 }] }
    };

    store.save(entry1);
    expect(fs.existsSync(filePath)).toBe(true);
    expect(store.count()).toBe(1);

    // Reload from disk in a fresh instance
    const reloadedStore = new FixtureStore(filePath);
    expect(reloadedStore.count()).toBe(1);
    expect(reloadedStore.find(entry1.signature)?.response.body).toEqual([{ id: 1 }]);

    // Upsert same signature
    reloadedStore.save({
      ...entry1,
      response: { ...entry1.response, body: [{ id: 1 }, { id: 2 }] }
    });
    expect(reloadedStore.count()).toBe(1);
    expect(reloadedStore.find(entry1.signature)?.response.body).toEqual([{ id: 1 }, { id: 2 }]);

    // Remove & clear
    expect(reloadedStore.remove(entry1.signature)).toBe(true);
    expect(reloadedStore.count()).toBe(0);

    reloadedStore.save(entry1);
    reloadedStore.clear();
    expect(reloadedStore.count()).toBe(0);
  });

  it("loads legacy array fixture files seamlessly", () => {
    const filePath = createTempFixturePath("legacy.json");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      JSON.stringify([
        {
          signature: "GET::/api/ping::null",
          recordedAt: "2026-01-01T00:00:00.000Z",
          request: { method: "GET", url: "/api/ping", headers: {}, body: null },
          response: { status: 200, statusText: "OK", headers: {}, body: { pong: true } }
        }
      ]),
      "utf-8"
    );

    const store = new FixtureStore(filePath);
    expect(store.count()).toBe(1);
    expect(store.find("GET::/api/ping::null")?.response.body).toEqual({ pong: true });
  });
});

describe("MockReplayEngine", () => {
  it("tracks stats and supports runtime mode switching", async () => {
    const engine = new MockReplayEngine({ mode: "record" });
    expect(engine.getMode()).toBe("record");

    await engine.record(
      { method: "GET", url: "/api/profile", headers: { Authorization: "Bearer secret" } },
      { status: 200, statusText: "OK", headers: {}, body: { id: 1, token: "abc" } }
    );

    expect(engine.getStats().recorded).toBe(1);
    const saved = engine.getFixtures()[0];
    expect(saved.request.headers.authorization).toBe(REDACTED_PLACEHOLDER);
    expect((saved.response.body as { token: string }).token).toBe(REDACTED_PLACEHOLDER);

    engine.setMode("replay");
    expect(engine.isReplayOnlyMode()).toBe(true);

    const { entry } = engine.findMatch({ method: "GET", url: "/api/profile" });
    expect(entry).not.toBeNull();
  });
});
