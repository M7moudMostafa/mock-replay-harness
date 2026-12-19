import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FixtureStore,
  MockReplayEngine,
  REDACTED_PLACEHOLDER,
  createSeedFixture,
  generateFixturesFromOpenApi
} from "../src/core/index.js";

const tempDirs = [];

function createTempPath(filename = "session.json") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mrh-seed-test-"));
  tempDirs.push(dir);
  return path.join(dir, filename);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Named Scenarios & Contract-First Seeding (v2.1.0)", () => {
  it("switches between named scenarios (default, empty, error) and falls back cleanly for shared endpoints", () => {
    const seededDefault = createSeedFixture(
      { method: "GET", url: "/api/users" },
      { status: 200, responseBody: { users: [{ id: 1, name: "Ada" }] } }
    );
    const seededEmpty = createSeedFixture(
      { method: "GET", url: "/api/users" },
      { status: 200, scenario: "empty", responseBody: { users: [] } }
    );
    const seededError = createSeedFixture(
      { method: "GET", url: "/api/users" },
      { status: 500, scenario: "error", responseBody: { error: "Internal Server Error" } }
    );
    const sharedProfile = createSeedFixture(
      { method: "GET", url: "/api/profile" },
      { status: 200, responseBody: { id: 1, role: "admin" } }
    );

    const engine = new MockReplayEngine({
      mode: "replay",
      fixtures: [seededDefault, seededEmpty, seededError, sharedProfile]
    });

    expect(engine.listScenarios()).toEqual(["default", "empty", "error"]);

    expect(engine.findMatch({ method: "GET", url: "/api/users" }).entry.response.body).toEqual({
      users: [{ id: 1, name: "Ada" }]
    });

    engine.setScenario("empty");
    expect(engine.findMatch({ method: "GET", url: "/api/users" }).entry.response.body).toEqual({
      users: []
    });
    // Shared untagged endpoint still works in "empty" scenario
    expect(engine.findMatch({ method: "GET", url: "/api/profile" }).entry.response.body).toEqual({
      id: 1,
      role: "admin"
    });

    engine.setScenario("error");
    const errMatch = engine.findMatch({ method: "GET", url: "/api/users" });
    expect(errMatch.entry.response.status).toBe(500);
    expect(errMatch.entry.response.body).toEqual({ error: "Internal Server Error" });
  });

  it("supports header-based scenario routing via stateful.scenarioHeader", () => {
    const engine = new MockReplayEngine({
      mode: "replay",
      stateful: { scenarioHeader: "x-mock-scenario" },
      fixtures: [
        createSeedFixture({ method: "GET", url: "/api/orders" }, { responseBody: { orders: [1] } }),
        createSeedFixture(
          { method: "GET", url: "/api/orders" },
          { scenario: "empty", responseBody: { orders: [] } }
        )
      ]
    });

    expect(
      engine.findMatch({ method: "GET", url: "/api/orders" }).entry.response.body
    ).toEqual({ orders: [1] });

    expect(
      engine.findMatch({
        method: "GET",
        url: "/api/orders",
        headers: { "x-mock-scenario": "empty" }
      }).entry.response.body
    ).toEqual({ orders: [] });
  });

  it("replaces seeded fixtures automatically when a real response is recorded", async () => {
    const filePath = createTempPath();
    const store = new FixtureStore(filePath);

    const seeded = createSeedFixture(
      { method: "GET", url: "/api/tasks" },
      { status: 200, responseBody: { tasks: [{ id: 1, title: "Contract Stub" }] } }
    );
    store.save(seeded);
    expect(store.entries[0].seeded).toBe(true);

    const engine = new MockReplayEngine({
      mode: "record",
      fixtures: store.entries,
      onRecord: (entry) => store.save(entry)
    });

    await engine.record(
      { method: "GET", url: "/api/tasks" },
      { status: 200, statusText: "OK", headers: {}, body: { tasks: [{ id: 99, title: "Live API" }] } }
    );

    const reloaded = new FixtureStore(filePath);
    expect(reloaded.count()).toBe(1);
    expect(reloaded.entries[0].seeded).toBeUndefined();
    expect(reloaded.entries[0].response.body).toEqual({
      tasks: [{ id: 99, title: "Live API" }]
    });
  });

  it("sanitizes secrets in seeded fixtures", () => {
    const seeded = createSeedFixture(
      {
        method: "POST",
        url: "/api/login?api_key=seed-secret",
        headers: { Authorization: "Bearer seed-bearer" },
        body: { username: "ada", password: "seed-password" }
      },
      {
        status: 200,
        responseBody: { accessToken: "seed-access-token", ok: true }
      }
    );

    expect(seeded.request.headers.authorization).toBe(REDACTED_PLACEHOLDER);
    expect(seeded.request.body.password).toBe(REDACTED_PLACEHOLDER);
    expect(seeded.response.body.accessToken).toBe(REDACTED_PLACEHOLDER);
    expect(seeded.response.body.ok).toBe(true);
    expect(JSON.stringify(seeded)).not.toContain("seed-secret");
    expect(JSON.stringify(seeded)).not.toContain("seed-bearer");
    expect(JSON.stringify(seeded)).not.toContain("seed-password");
    expect(JSON.stringify(seeded)).not.toContain("seed-access-token");
  });

  it("generates sanitized fixtures and named scenarios from OpenAPI 3.x specs", () => {
    const spec = {
      openapi: "3.0.3",
      info: { title: "Demo API", version: "1.0.0" },
      paths: {
        "/api/users": {
          get: {
            responses: {
              "200": {
                description: "User list",
                content: {
                  "application/json": {
                    examples: {
                      success: { value: { users: [{ id: 1, name: "Ada" }] } },
                      empty: { value: { users: [] } }
                    }
                  }
                }
              },
              "500": {
                description: "Server error",
                content: {
                  "application/json": {
                    example: { error: "Database unavailable" }
                  }
                }
              }
            }
          }
        },
        "/api/users/{id}": {
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "integer", example: 42 } }
          ],
          get: {
            responses: {
              "200": {
                description: "Single user",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/User" }
                  }
                }
              }
            }
          }
        }
      },
      components: {
        schemas: {
          User: {
            type: "object",
            properties: {
              id: { type: "integer", example: 42 },
              email: { type: "string", format: "email" },
              role: { type: "string", enum: ["admin", "member"] }
            }
          }
        }
      }
    };

    const fixtures = generateFixturesFromOpenApi(spec);
    expect(fixtures).toHaveLength(4);

    const engine = new MockReplayEngine({ mode: "replay", fixtures });

    // Default / success
    expect(engine.findMatch({ method: "GET", url: "/api/users" }).entry.response.body).toEqual({
      users: [{ id: 1, name: "Ada" }]
    });

    // Empty scenario
    engine.setScenario("empty");
    expect(engine.findMatch({ method: "GET", url: "/api/users" }).entry.response.body).toEqual({
      users: []
    });

    // Error scenario
    engine.setScenario("error");
    const errRes = engine.findMatch({ method: "GET", url: "/api/users" }).entry.response;
    expect(errRes.status).toBe(500);
    expect(errRes.body).toEqual({ error: "Database unavailable" });

    // Synthesized schema with $ref and path parameter
    engine.setScenario("default");
    expect(engine.findMatch({ method: "GET", url: "/api/users/42" }).entry.response.body).toEqual({
      id: 42,
      email: "user@example.com",
      role: "admin"
    });
  });
});
