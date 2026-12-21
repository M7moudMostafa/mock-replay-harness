import { describe, expect, it } from "vitest";
import {
  MockReplayConfigError,
  MockReplayEngine,
  buildRequestSignature,
  createRequestMatcher,
  normalizeRequest,
  normalizeUrl,
  type ExhaustionStrategy,
  type MockReplayMode
} from "../src/core/index.js";

describe("Smart Request Matching (v2.0.0)", () => {
  it("matches identical requests with different timestamps when configured", () => {
    const config = {
      matching: {
        ignoreQueryParams: ["timestamp", "_t"],
        ignoreBodyFields: ["timestamp"],
        ignoreTimestamps: true
      }
    };

    const sig1 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/events?type=click&timestamp=1700000001&sent=2026-01-01T10:00:00Z",
        body: {
          event: "checkout",
          amount: 4999,
          timestamp: 1700000001,
          occurredAt: "2026-01-01T10:00:00.123Z"
        }
      },
      config
    );

    const sig2 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/events?sent=2026-12-18T12:30:45Z&type=click&timestamp=1799999999",
        body: {
          occurredAt: "2026-12-18T12:30:45.999Z",
          amount: 4999,
          timestamp: 1799999999,
          event: "checkout"
        }
      },
      config
    );

    expect(sig1).toBe(sig2);

    const sigDifferentAmount = buildRequestSignature(
      {
        method: "POST",
        url: "/api/events?type=click&timestamp=1799999999&sent=2026-12-18T12:30:45Z",
        body: {
          event: "checkout",
          amount: 5000,
          timestamp: 1799999999,
          occurredAt: "2026-12-18T12:30:45.999Z"
        }
      },
      config
    );

    expect(sigDifferentAmount).not.toBe(sig1);
  });

  it("ignores UUIDs across URL paths, query params, bodies, and headers when ignoreUuids is true", () => {
    const matcher = createRequestMatcher({
      matching: {
        ignoreUuids: true,
        matchHeaders: ["x-correlation-id", "accept-language"]
      }
    });

    const sig1 = matcher.computeSignature({
      method: "POST",
      url: "/api/orders/550e8400-e29b-41d4-a716-446655440000?trace=123e4567-e89b-12d3-a456-426614174000",
      headers: {
        "x-correlation-id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
        "accept-language": "en-US"
      },
      body: {
        idempotencyKey: "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
        productId: 42
      }
    });

    const sig2 = matcher.computeSignature({
      method: "POST",
      url: "/api/orders/f47ac10b-58cc-4372-a567-0e02b2c3d479?trace=7c9e6679-7425-40de-944b-e07fc1f90ae7",
      headers: {
        "x-correlation-id": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
        "accept-language": "en-US"
      },
      body: {
        idempotencyKey: "3d6f0a5c-9c4c-4a62-9e5a-2b5c4d3e2f1a",
        productId: 42
      }
    });

    expect(sig1).toBe(sig2);

    const sigDifferentProduct = matcher.computeSignature({
      method: "POST",
      url: "/api/orders/f47ac10b-58cc-4372-a567-0e02b2c3d479?trace=7c9e6679-7425-40de-944b-e07fc1f90ae7",
      headers: {
        "x-correlation-id": "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
        "accept-language": "en-US"
      },
      body: {
        idempotencyKey: "3d6f0a5c-9c4c-4a62-9e5a-2b5c4d3e2f1a",
        productId: 99
      }
    });

    expect(sigDifferentProduct).not.toBe(sig1);
  });

  it("does NOT ignore UUIDs automatically unless ignoreUuids is explicitly enabled", () => {
    const sig1 = buildRequestSignature({
      method: "GET",
      url: "/api/orders/550e8400-e29b-41d4-a716-446655440000"
    });
    const sig2 = buildRequestSignature({
      method: "GET",
      url: "/api/orders/f47ac10b-58cc-4372-a567-0e02b2c3d479"
    });

    expect(sig1).not.toBe(sig2);
  });

  it("ignores nonces and cache-busting parameters when configured", () => {
    const config = {
      matching: {
        ignoreNonces: true
      }
    };

    const sig1 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/search?q=books&nonce=abc123&_cb=111&bust=999",
        body: { query: "books", nonce: "n-1", cacheBuster: "cb-1" }
      },
      config
    );

    const sig2 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/search?nonce=xyz789&q=books&_t=222&rnd=555",
        body: { query: "books", nonce: "n-2", cacheBuster: "cb-2" }
      },
      config
    );

    expect(sig1).toBe(sig2);
  });

  it("ignores selected request headers while preserving meaningful headers", () => {
    const config = {
      matching: {
        matchHeaders: "all" as const,
        ignoreHeaders: ["x-request-id", "x-trace-id"]
      }
    };

    const sig1 = buildRequestSignature(
      {
        method: "GET",
        url: "/api/dashboard",
        headers: {
          "X-Request-Id": "req-1",
          "X-Trace-Id": "trace-aaa",
          "X-Tenant": "acme",
          "Accept-Language": "en"
        }
      },
      config
    );

    const sig2 = buildRequestSignature(
      {
        method: "GET",
        url: "/api/dashboard",
        headers: {
          "x-request-id": "req-2",
          "x-trace-id": "trace-bbb",
          "x-tenant": "acme",
          "accept-language": "en"
        }
      },
      config
    );

    const sigDifferentTenant = buildRequestSignature(
      {
        method: "GET",
        url: "/api/dashboard",
        headers: {
          "x-request-id": "req-3",
          "x-tenant": "globex",
          "accept-language": "en"
        }
      },
      config
    );

    expect(sig1).toBe(sig2);
    expect(sigDifferentTenant).not.toBe(sig1);
  });

  it("supports nested JSON ignorePaths (dot paths, array wildcards, indexes, recursive descent)", () => {
    const config = {
      matching: {
        ignorePaths: [
          "$.metadata.generatedAt",
          "$.items[*].ephemeralId",
          "$.audit[0].trace",
          "$..clientNonce"
        ]
      }
    };

    const sig1 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/batch",
        body: {
          metadata: { source: "web", generatedAt: "2026-01-01T00:00:00Z" },
          items: [
            { name: "A", ephemeralId: "e-1", nested: { clientNonce: "n-1" } },
            { name: "B", ephemeralId: "e-2", nested: { clientNonce: "n-2" } }
          ],
          audit: [
            { trace: "t-1", actor: "alice" },
            { trace: "keep-me", actor: "bob" }
          ]
        }
      },
      config
    );

    const sig2 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/batch",
        body: {
          audit: [
            { actor: "alice", trace: "t-999" },
            { actor: "bob", trace: "keep-me" }
          ],
          items: [
            { nested: { clientNonce: "n-99" }, ephemeralId: "e-88", name: "A" },
            { nested: { clientNonce: "n-100" }, ephemeralId: "e-99", name: "B" }
          ],
          metadata: { generatedAt: "2026-12-31T23:59:59Z", source: "web" }
        }
      },
      config
    );

    expect(sig1).toBe(sig2);

    const sigDifferentAudit1 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/batch",
        body: {
          metadata: { source: "web", generatedAt: "2026-12-31T23:59:59Z" },
          items: [
            { name: "A", ephemeralId: "e-88", nested: { clientNonce: "n-99" } },
            { name: "B", ephemeralId: "e-99", nested: { clientNonce: "n-100" } }
          ],
          audit: [
            { trace: "t-999", actor: "alice" },
            { trace: "CHANGED", actor: "bob" }
          ]
        }
      },
      config
    );

    expect(sigDifferentAudit1).not.toBe(sig1);
  });

  it("supports custom ignorePatterns for randomly generated identifiers", () => {
    const config = {
      matching: {
        ignorePatterns: [{ pattern: /req_[a-z0-9]{8}/gi, placeholder: "<REQ_ID>" }]
      }
    };

    const sig1 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/jobs?ref=req_abcd1234",
        body: { jobRef: "req_1111aaaa", type: "export" }
      },
      config
    );
    const sig2 = buildRequestSignature(
      {
        method: "POST",
        url: "/api/jobs?ref=req_zzzz9999",
        body: { jobRef: "req_9999ffff", type: "export" }
      },
      config
    );

    expect(sig1).toBe(sig2);
  });

  it("differentiates different HTTP methods, URLs, and meaningful request bodies", () => {
    const sigGet = buildRequestSignature({ method: "GET", url: "/api/users/1" });
    const sigPost = buildRequestSignature({ method: "POST", url: "/api/users/1" });
    const sigPut = buildRequestSignature({ method: "PUT", url: "/api/users/1" });
    const sigDelete = buildRequestSignature({ method: "DELETE", url: "/api/users/1" });
    const sigOtherUrl = buildRequestSignature({ method: "GET", url: "/api/users/2" });

    expect(new Set([sigGet, sigPost, sigPut, sigDelete, sigOtherUrl]).size).toBe(5);

    const sigBodyA = buildRequestSignature({
      method: "POST",
      url: "/api/users",
      body: { name: "Alice", role: "admin" }
    });
    const sigBodyB = buildRequestSignature({
      method: "POST",
      url: "/api/users",
      body: { name: "Alice", role: "viewer" }
    });
    expect(sigBodyA).not.toBe(sigBodyB);
  });

  it("supports optional trailing slash URL normalization", () => {
    const a = normalizeUrl("/api/users/", { normalizeTrailingSlash: true });
    const b = normalizeUrl("/api/users", { normalizeTrailingSlash: true });
    expect(a).toBe("/api/users");
    expect(a).toBe(b);

    expect(normalizeUrl("/", { normalizeTrailingSlash: true })).toBe("/");
  });

  it("enforces exact-match mode without stripping or normalizing fields/params/key order", () => {
    const exactConfig = { matching: { exact: true } };

    const q1 = buildRequestSignature({ method: "GET", url: "/api/items?a=1&b=2" }, exactConfig);
    const q2 = buildRequestSignature({ method: "GET", url: "/api/items?b=2&a=1" }, exactConfig);
    expect(q1).not.toBe(q2);

    const t1 = buildRequestSignature({ method: "GET", url: "/api/items?_t=1" }, exactConfig);
    const t2 = buildRequestSignature({ method: "GET", url: "/api/items?_t=2" }, exactConfig);
    expect(t1).not.toBe(t2);

    const b1 = buildRequestSignature(
      { method: "POST", url: "/api/items", body: { a: 1, b: 2 } },
      exactConfig
    );
    const b2 = buildRequestSignature(
      { method: "POST", url: "/api/items", body: { b: 2, a: 1 } },
      exactConfig
    );
    expect(b1).not.toBe(b2);

    const b1Copy = buildRequestSignature(
      { method: "POST", url: "/api/items", body: JSON.stringify({ a: 1, b: 2 }) },
      exactConfig
    );
    expect(b1).toBe(b1Copy);
  });

  it("never mutates the original request object or nested body/headers", () => {
    const original = {
      method: "post",
      url: "/api/orders?b=2&a=1&timestamp=123",
      headers: { "X-Request-Id": "req-1", "X-Keep": "yes" },
      body: {
        z: 1,
        a: 2,
        timestamp: 123,
        metadata: { generatedAt: "2026-01-01T00:00:00Z", version: 2 }
      }
    };
    const snapshot = JSON.stringify(original);

    const normalized = normalizeRequest(original, {
      matching: {
        ignoreQueryParams: ["timestamp"],
        ignoreHeaders: ["x-request-id"],
        ignoreBodyFields: ["timestamp"],
        ignorePaths: ["$.metadata.generatedAt"]
      }
    });

    expect(JSON.stringify(original)).toBe(snapshot);
    expect(normalized.headers["x-request-id"]).toBeUndefined();
    expect(normalized.headers["x-keep"]).toBe("yes");
    const normBody = normalized.body as {
      timestamp?: unknown;
      metadata: { generatedAt?: unknown; version: number };
    };
    expect(normBody.timestamp).toBeUndefined();
    expect(normBody.metadata.generatedAt).toBeUndefined();
    expect(normBody.metadata.version).toBe(2);
  });

  it("validates configuration and throws MockReplayConfigError on invalid options", () => {
    expect(() => new MockReplayEngine({ mode: "invalid-mode" as MockReplayMode })).toThrow(
      MockReplayConfigError
    );
    expect(() => new MockReplayEngine({ replayDelayMs: -5 })).toThrow(MockReplayConfigError);
    expect(
      () =>
        new MockReplayEngine({
          matching: { ignoreQueryParams: "timestamp" as unknown as string[] }
        })
    ).toThrow(MockReplayConfigError);
    expect(
      () =>
        new MockReplayEngine({
          sequencing: { onExhausted: "explode" as ExhaustionStrategy }
        })
    ).toThrow(MockReplayConfigError);
    expect(
      () =>
        new MockReplayEngine({
          sanitization: { replacement: 123 as unknown as string }
        })
    ).toThrow(MockReplayConfigError);
  });
});
