import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFetchHarness } from "../src/browser/index.js";
import {
  FixtureStore,
  MockReplayEngine,
  REDACTED_PLACEHOLDER,
  createSanitizer,
  sanitizeValue
} from "../src/core/index.js";

const originalGlobalFetch = globalThis.fetch;
const tempDirs = [];

function createTempFixturePath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-san-test-"));
  tempDirs.push(dir);
  return path.join(dir, "sanitized-session.json");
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

describe("Automatic Secret & Sensitive Data Sanitization (v2.0.0)", () => {
  it("sanitizes Authorization headers, Bearer tokens, cookies, API keys, passwords, tokens, and session IDs", () => {
    const sanitizer = createSanitizer();

    const rawHeaders = {
      Authorization: "Bearer super-secret-bearer-token-123",
      Cookie: "session_id=abc123; theme=dark",
      "Set-Cookie": "sid=xyz987; HttpOnly; Secure",
      "X-API-Key": "sk-live-secret-api-key",
      "X-Session-Id": "sess-999888",
      "X-Custom-Note": "Forwarding Bearer embedded-bearer-token-456",
      "Content-Type": "application/json"
    };

    const sanitizedHeaders = sanitizer.sanitizeHeaders(rawHeaders);

    expect(sanitizedHeaders.authorization).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedHeaders.cookie).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedHeaders["set-cookie"]).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedHeaders["x-api-key"]).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedHeaders["x-session-id"]).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedHeaders["x-custom-note"]).toBe(`Forwarding Bearer ${REDACTED_PLACEHOLDER}`);
    expect(sanitizedHeaders["content-type"]).toBe("application/json");

    const rawBody = {
      username: "john",
      password: "secret123",
      accessToken: "abc123",
      refreshToken: "xyz456",
      sessionId: "sess-12345",
      nested: {
        credentials: {
          apiKey: "key-999",
          currentPassword: "old-password",
          clientSecret: "top-secret"
        },
        jwtNote:
          "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
        safeField: "keep-this"
      }
    };

    const sanitizedBody = sanitizer.sanitizeBody(rawBody);

    expect(sanitizedBody.username).toBe("john");
    expect(sanitizedBody.password).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedBody.accessToken).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedBody.refreshToken).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedBody.sessionId).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedBody.nested.credentials).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedBody.nested.jwtNote).toBe(REDACTED_PLACEHOLDER);
    expect(sanitizedBody.nested.safeField).toBe("keep-this");
  });

  it("supports custom sensitive fields, paths, regex patterns, and custom redaction replacement", () => {
    const sanitizer = createSanitizer({
      replacement: "[MASKED]",
      fields: ["ssn", "creditCard"],
      headers: ["x-internal-secret"],
      paths: ["$.billing.cvv", "$.accounts[*].pin"],
      patterns: [
        { pattern: /sk_live_[A-Za-z0-9]+/g, replacement: "[STRIPE_KEY]" },
        /\b\d{3}-\d{2}-\d{4}\b/
      ]
    });

    const body = {
      name: "Jane",
      ssn: "123-45-6789",
      creditCard: "4111-1111-1111-1111",
      billing: { cvv: "999", zip: "94107" },
      accounts: [
        { label: "checking", pin: "4321" },
        { label: "savings", pin: "8765" }
      ],
      notes: "Use key sk_live_abc123XYZ and reference 987-65-4321"
    };

    const headers = {
      "X-Internal-Secret": "shhh",
      "X-Public": "hello"
    };

    const cleanBody = sanitizer.sanitizeBody(body);
    const cleanHeaders = sanitizer.sanitizeHeaders(headers);

    expect(cleanBody.name).toBe("Jane");
    expect(cleanBody.ssn).toBe("[MASKED]");
    expect(cleanBody.creditCard).toBe("[MASKED]");
    expect(cleanBody.billing.cvv).toBe("[MASKED]");
    expect(cleanBody.billing.zip).toBe("94107");
    expect(cleanBody.accounts[0].pin).toBe("[MASKED]");
    expect(cleanBody.accounts[1].pin).toBe("[MASKED]");
    expect(cleanBody.notes).toBe("Use key [STRIPE_KEY] and reference [MASKED]");

    expect(cleanHeaders["x-internal-secret"]).toBe("[MASKED]");
    expect(cleanHeaders["x-public"]).toBe("hello");
  });

  it("sanitizes sensitive query parameters in stored request URLs and JSON string bodies", () => {
    const sanitizer = createSanitizer();

    const cleanUrl = sanitizer.sanitizeUrl(
      "https://api.example.com/v1/data?api_key=secret-key-abc&page=2&token=tok-999"
    );
    expect(cleanUrl).not.toContain("secret-key-abc");
    expect(cleanUrl).not.toContain("tok-999");
    expect(cleanUrl).toContain("page=2");

    const rawJsonString = JSON.stringify({ user: "alice", password: "raw-json-password" });
    const cleanJsonString = sanitizer.sanitizeBody(rawJsonString);
    expect(cleanJsonString).not.toContain("raw-json-password");
    expect(JSON.parse(cleanJsonString)).toEqual({
      user: "alice",
      password: REDACTED_PLACEHOLDER
    });
  });

  it("never mutates original request or response objects", async () => {
    const originalRequest = {
      method: "POST",
      url: "/api/auth/login?api_key=query-secret-1",
      headers: {
        Authorization: "Bearer orig-bearer-token",
        Cookie: "sid=orig-cookie-secret"
      },
      body: {
        username: "john",
        password: "orig-password-123",
        nested: { refreshToken: "orig-refresh-token" }
      }
    };

    const originalResponse = {
      status: 200,
      statusText: "OK",
      headers: {
        "Set-Cookie": "session_id=orig-set-cookie; HttpOnly"
      },
      body: {
        user: { id: 1, name: "John" },
        accessToken: "orig-access-token",
        refreshToken: "orig-response-refresh-token"
      }
    };

    const reqSnapshot = JSON.stringify(originalRequest);
    const resSnapshot = JSON.stringify(originalResponse);

    const engine = new MockReplayEngine({ mode: "record" });
    const entry = await engine.record(originalRequest, originalResponse);

    // Originals are 100% untouched
    expect(JSON.stringify(originalRequest)).toBe(reqSnapshot);
    expect(JSON.stringify(originalResponse)).toBe(resSnapshot);

    // Sanitized entry contains no original secrets
    const serializedEntry = JSON.stringify(entry);
    for (const secret of [
      "query-secret-1",
      "orig-bearer-token",
      "orig-cookie-secret",
      "orig-password-123",
      "orig-refresh-token",
      "orig-set-cookie",
      "orig-access-token",
      "orig-response-refresh-token"
    ]) {
      expect(serializedEntry).not.toContain(secret);
    }
  });

  it("ensures persisted fixture files on disk contain zero original secrets while live fetch response stays intact", async () => {
    const fixtureFile = createTempFixturePath();
    const store = new FixtureStore(fixtureFile);

    const liveSecrets = {
      reqAuth: "Bearer live-auth-secret-777",
      reqPassword: "ultra-secret-password-888",
      reqApiKey: "live-api-key-999",
      resAccessToken: "live-access-token-111",
      resRefreshToken: "live-refresh-token-222",
      resCookie: "session_id=live-cookie-333; HttpOnly"
    };

    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          username: "john",
          accessToken: liveSecrets.resAccessToken,
          refreshToken: liveSecrets.resRefreshToken
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": liveSecrets.resCookie
          }
        }
      );
    });

    const uninstall = installFetchHarness({
      mode: "record",
      onRecord: (entry) => store.save(entry)
    });

    try {
      const liveResponse = await fetch(
        `http://localhost:3000/api/login?api_key=${liveSecrets.reqApiKey}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: liveSecrets.reqAuth
          },
          body: JSON.stringify({
            username: "john",
            password: liveSecrets.reqPassword
          })
        }
      );

      // Application still receives the unmutated live response during recording!
      const liveJson = await liveResponse.json();
      expect(liveJson.accessToken).toBe(liveSecrets.resAccessToken);
      expect(liveJson.refreshToken).toBe(liveSecrets.resRefreshToken);
    } finally {
      uninstall();
    }

    // Inspect raw JSON file written to disk
    const rawDiskContents = fs.readFileSync(fixtureFile, "utf-8");
    for (const secret of Object.values(liveSecrets)) {
      expect(rawDiskContents).not.toContain(secret);
    }
    expect(rawDiskContents).toContain(REDACTED_PLACEHOLDER);
    expect(rawDiskContents).toContain('"username": "john"');
  });

  it("provides sanitizeValue standalone helper", () => {
    const input = { user: "alice", nested: { password: "pw", token: "tk" } };
    const clean = sanitizeValue(input, { replacement: "***" });
    expect(clean).toEqual({ user: "alice", nested: { password: "***", token: "***" } });
    expect(input.nested.password).toBe("pw");
  });
});
